// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  SapProjectSettings,
  SapProjectSettingsGetParams,
  SapProjectSettingsSetParams,
} from "./protocol.ts";
import { canonicalWorkspacePath } from "./ports/workspaceT3.ts";

const PROJECT_SETTINGS_SCHEMA_VERSION = 1 as const;

interface StoredProjectEntry {
  readonly projectId: string | null;
  readonly workspaceRoot: string | null;
  readonly isSapRepository: boolean;
  readonly defaultProfileId: string | null;
  readonly autoAttachWorktrees: boolean;
  readonly updatedAt: string;
}

interface StoredDetachedEntry {
  readonly workspaceId: string;
  readonly worktreePath: string | null;
  readonly detachedAt: string;
}

interface ProjectSettingsFileDocument {
  readonly schemaVersion: 1;
  readonly projectsById: Record<string, StoredProjectEntry>;
  readonly projectsByRoot: Record<string, StoredProjectEntry>;
  readonly detachedWorkspaces: Record<string, StoredDetachedEntry>;
}

export interface SapAdeProjectSettingsStore {
  readonly filePath: string;
  get(query: SapProjectSettingsGetParams): SapProjectSettings;
  set(input: SapProjectSettingsSetParams): SapProjectSettings;
  isWorktreeDetached(workspaceId: string, worktreePath?: string | undefined): boolean;
  markWorktreeDetached(workspaceId: string, worktreePath?: string | undefined): void;
  clearWorktreeDetached(workspaceId: string, worktreePath?: string | undefined): void;
  reload(): void;
}

export interface SapAdeProjectSettingsStoreOptions {
  readonly filePath: string;
}

export type SapContextBindingStatus = "bound" | "detached" | "unbound";

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const normalizeOptionalId = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeOptionalRoot = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? canonicalWorkspacePath(trimmed) : null;
};

const normalizeRawResolvedRoot = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? NodePath.resolve(trimmed) : null;
};

const nowIso = (): string => {
  // oxlint-disable-next-line effecttsgo/global-date -- Project settings record wall-clock update timestamps outside Effect services.
  return new Date().toISOString();
};

const emptyDocument = (): ProjectSettingsFileDocument => ({
  schemaVersion: PROJECT_SETTINGS_SCHEMA_VERSION,
  projectsById: {},
  projectsByRoot: {},
  detachedWorkspaces: {},
});

const parseProjectEntry = (raw: unknown): StoredProjectEntry | null => {
  if (!isPlainRecord(raw)) return null;
  const projectId = normalizeOptionalId(raw.projectId);
  const workspaceRoot = normalizeOptionalRoot(raw.workspaceRoot);
  if (projectId === null && workspaceRoot === null) return null;
  return {
    projectId,
    workspaceRoot,
    isSapRepository: raw.isSapRepository === true,
    defaultProfileId: normalizeOptionalId(raw.defaultProfileId),
    autoAttachWorktrees: raw.autoAttachWorktrees === true,
    updatedAt: typeof raw.updatedAt === "string" && raw.updatedAt.length > 0 ? raw.updatedAt : "",
  };
};

const parseDetachedEntry = (key: string, raw: unknown): StoredDetachedEntry | null => {
  if (!isPlainRecord(raw)) return null;
  const workspaceId = normalizeOptionalId(raw.workspaceId) ?? normalizeOptionalId(key);
  if (workspaceId === null) return null;
  return {
    workspaceId,
    worktreePath: normalizeOptionalRoot(raw.worktreePath),
    detachedAt:
      typeof raw.detachedAt === "string" && raw.detachedAt.length > 0 ? raw.detachedAt : "",
  };
};

const readDocument = (filePath: string): ProjectSettingsFileDocument => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
    if (!isPlainRecord(parsed)) return emptyDocument();
    const doc = emptyDocument();
    if (isPlainRecord(parsed.projectsById)) {
      for (const [key, value] of Object.entries(parsed.projectsById)) {
        const entry = parseProjectEntry(value);
        if (entry !== null) {
          const id = entry.projectId ?? normalizeOptionalId(key);
          if (id !== null) doc.projectsById[id] = { ...entry, projectId: id };
        }
      }
    }
    if (isPlainRecord(parsed.projectsByRoot)) {
      for (const [key, value] of Object.entries(parsed.projectsByRoot)) {
        const entry = parseProjectEntry(value);
        if (entry !== null) {
          const root = entry.workspaceRoot ?? normalizeOptionalRoot(key);
          if (root !== null) doc.projectsByRoot[root] = { ...entry, workspaceRoot: root };
        }
      }
    }
    if (isPlainRecord(parsed.detachedWorkspaces)) {
      for (const [key, value] of Object.entries(parsed.detachedWorkspaces)) {
        const entry = parseDetachedEntry(key, value);
        if (entry !== null) {
          doc.detachedWorkspaces[entry.workspaceId] = entry;
        }
      }
    }
    return doc;
  } catch {
    return emptyDocument();
  }
};

const writeAtomic = (filePath: string, doc: ProjectSettingsFileDocument): void => {
  const directory = NodePath.dirname(filePath);
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    NodeFS.chmodSync(directory, 0o700);
  } catch {
    // Shared parent directories may reject chmod; the file mode below is authoritative.
  }
  const temporary = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(temporary, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  try {
    NodeFS.renameSync(temporary, filePath);
  } catch (error) {
    try {
      NodeFS.unlinkSync(temporary);
    } catch {
      // Temp file was already cleaned up.
    }
    throw error;
  }
  try {
    NodeFS.chmodSync(filePath, 0o600);
  } catch {
    // Write mode already applied on a new file.
  }
};

export function defaultSapProjectSettings(
  query: SapProjectSettingsGetParams = {},
): SapProjectSettings {
  return {
    projectId: normalizeOptionalId(query.projectId),
    workspaceRoot: normalizeOptionalRoot(query.workspaceRoot),
    isSapRepository: false,
    defaultProfileId: null,
    autoAttachWorktrees: false,
    updatedAt: null,
  };
}

/**
 * Classifies a `sap.context` payload (JS core or Go host) to decide whether
 * auto-attach must skip the worktree because it is already bound or detached.
 */
export function classifySapContextBinding(data: unknown): SapContextBindingStatus {
  if (!isPlainRecord(data)) return "unbound";
  const workspace = isPlainRecord(data.workspace) ? data.workspace : null;
  if (data.detached === true || workspace?.detached === true) {
    return "detached";
  }
  if (data.bound === true) {
    return "bound";
  }
  const directProfile = isPlainRecord(data.profile) ? data.profile : null;
  if (
    directProfile !== null &&
    typeof directProfile.id === "string" &&
    directProfile.id.trim().length > 0
  ) {
    return "bound";
  }
  const nestedProfile =
    workspace !== null && isPlainRecord(workspace.profile) ? workspace.profile : null;
  if (
    nestedProfile !== null &&
    typeof nestedProfile.id === "string" &&
    nestedProfile.id.trim().length > 0
  ) {
    return "bound";
  }
  return "unbound";
}

/**
 * Persistent SAP ADE project settings and detached-worktree registry stored in
 * `<stateDir>/sap-ade/project-settings.json` (0o600 atomic writes, lazy on first write).
 * Inspects a `sap.context` payload returned by the Go sidecar to determine binding state.
 */
export function createSapAdeProjectSettingsStore(
  options: SapAdeProjectSettingsStoreOptions,
): SapAdeProjectSettingsStore {
  const filePath = NodePath.resolve(options.filePath);
  let doc = readDocument(filePath);

  const persist = (): void => {
    writeAtomic(filePath, doc);
  };

  return {
    filePath,

    get(query: SapProjectSettingsGetParams): SapProjectSettings {
      const projectId = normalizeOptionalId(query.projectId);
      const workspaceRoot = normalizeOptionalRoot(query.workspaceRoot);
      const rawResolvedRoot = normalizeRawResolvedRoot(query.workspaceRoot);
      const byId = projectId !== null ? doc.projectsById[projectId] : undefined;
      let byRoot =
        workspaceRoot !== null
          ? (doc.projectsByRoot[workspaceRoot] ??
            (rawResolvedRoot !== null && rawResolvedRoot !== workspaceRoot
              ? doc.projectsByRoot[rawResolvedRoot]
              : undefined))
          : undefined;
      if (byRoot === undefined && workspaceRoot !== null) {
        const findByCanonicalRoot = (
          entries: Record<string, StoredProjectEntry>,
        ): StoredProjectEntry | undefined =>
          Object.values(entries).find(
            (entry) =>
              entry.workspaceRoot !== null &&
              canonicalWorkspacePath(entry.workspaceRoot) === workspaceRoot,
          );
        byRoot = findByCanonicalRoot(doc.projectsByRoot) ?? findByCanonicalRoot(doc.projectsById);
      }
      const matched = byId ?? byRoot;
      if (matched === undefined) {
        return defaultSapProjectSettings({
          ...(projectId === null ? {} : { projectId }),
          ...(workspaceRoot === null ? {} : { workspaceRoot }),
        });
      }
      return {
        projectId: projectId ?? matched.projectId,
        workspaceRoot: workspaceRoot ?? matched.workspaceRoot,
        isSapRepository: matched.isSapRepository,
        defaultProfileId: matched.defaultProfileId,
        autoAttachWorktrees: matched.autoAttachWorktrees,
        updatedAt: matched.updatedAt || null,
      };
    },

    set(input: SapProjectSettingsSetParams): SapProjectSettings {
      const projectId = normalizeOptionalId(input.projectId);
      const workspaceRoot = normalizeOptionalRoot(input.workspaceRoot);
      if (projectId === null && workspaceRoot === null) {
        throw new Error(
          "Укажите проект (projectId или workspaceRoot) для сохранения настроек SAP ADE.",
        );
      }
      const existing =
        (projectId !== null ? doc.projectsById[projectId] : undefined) ??
        (workspaceRoot !== null ? doc.projectsByRoot[workspaceRoot] : undefined);
      const resolvedProjectId = projectId ?? existing?.projectId ?? null;
      const resolvedWorkspaceRoot = workspaceRoot ?? existing?.workspaceRoot ?? null;
      const entry: StoredProjectEntry = {
        projectId: resolvedProjectId,
        workspaceRoot: resolvedWorkspaceRoot,
        isSapRepository: input.isSapRepository === true,
        defaultProfileId: normalizeOptionalId(input.defaultProfileId),
        autoAttachWorktrees: input.autoAttachWorktrees === true,
        updatedAt: nowIso(),
      };
      if (resolvedProjectId !== null) {
        doc.projectsById[resolvedProjectId] = entry;
      }
      if (resolvedWorkspaceRoot !== null) {
        doc.projectsByRoot[resolvedWorkspaceRoot] = entry;
      }
      persist();
      return {
        projectId: entry.projectId,
        workspaceRoot: entry.workspaceRoot,
        isSapRepository: entry.isSapRepository,
        defaultProfileId: entry.defaultProfileId,
        autoAttachWorktrees: entry.autoAttachWorktrees,
        updatedAt: entry.updatedAt,
      };
    },

    isWorktreeDetached(workspaceId: string, worktreePath?: string | undefined): boolean {
      const normalizedId = normalizeOptionalId(workspaceId);
      if (normalizedId !== null && doc.detachedWorkspaces[normalizedId] !== undefined) {
        return true;
      }
      const normalizedPath = normalizeOptionalRoot(worktreePath);
      if (normalizedPath === null) return false;
      return Object.values(doc.detachedWorkspaces).some(
        (entry) =>
          entry.worktreePath !== null &&
          (entry.worktreePath === normalizedPath ||
            canonicalWorkspacePath(entry.worktreePath) === normalizedPath),
      );
    },

    markWorktreeDetached(workspaceId: string, worktreePath?: string | undefined): void {
      const normalizedId = normalizeOptionalId(workspaceId);
      if (normalizedId === null) return;
      doc.detachedWorkspaces[normalizedId] = {
        workspaceId: normalizedId,
        worktreePath: normalizeOptionalRoot(worktreePath),
        detachedAt: nowIso(),
      };
      persist();
    },

    clearWorktreeDetached(workspaceId: string, worktreePath?: string | undefined): void {
      const normalizedId = normalizeOptionalId(workspaceId);
      const normalizedPath = normalizeOptionalRoot(worktreePath);
      let changed = false;
      if (normalizedId !== null && doc.detachedWorkspaces[normalizedId] !== undefined) {
        delete doc.detachedWorkspaces[normalizedId];
        changed = true;
      }
      if (normalizedPath !== null) {
        for (const [key, entry] of Object.entries(doc.detachedWorkspaces)) {
          if (entry.worktreePath !== null && entry.worktreePath === normalizedPath) {
            delete doc.detachedWorkspaces[key];
            changed = true;
          }
        }
      }
      if (changed) {
        persist();
      }
    },

    reload(): void {
      doc = readDocument(filePath);
    },
  };
}
