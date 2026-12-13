// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  CreateWorktreeInput,
  FocusedWorkspaceContext,
  ProjectRef,
  WorkspacePort,
  WorkspaceRef,
} from "@sap-ade/core/ports";
import type { SapAdeThreadIssueSummary } from "../protocol.ts";

export interface SapAdeProjectRecordView {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly deletedAt?: string | null;
}

export interface SapAdeThreadRecordView {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly archivedAt?: string | null;
  readonly deletedAt?: string | null;
  readonly issues?: ReadonlyArray<SapAdeThreadIssueSummary> | undefined;
}

/** Structural views of `ProjectStoreV2`, `ProjectionStoreV2`, and `GitManager`; no apps/server import. */
export interface SapAdeProjectStoreView {
  list(): Promise<ReadonlyArray<SapAdeProjectRecordView>>;
}

export interface SapAdeProjectionStoreView {
  listActiveThreads(): Promise<ReadonlyArray<SapAdeThreadRecordView>>;
}

export interface SapAdeGitManagerView {
  createWorktree(input: {
    readonly projectCwd: string;
    readonly branch: string;
    readonly newBranch?: string;
    readonly path?: string;
  }): Promise<{ readonly worktreePath: string; readonly branch: string }>;
}

export interface SapAdeWorkspacePortOptions {
  readonly projectStore: SapAdeProjectStoreView;
  readonly projectionStore: SapAdeProjectionStoreView;
  readonly git: SapAdeGitManagerView;
  readonly worktreesDir: string;
  readonly isWslUncPath?: ((path: string) => boolean) | undefined;
}

export interface SapAdeRpcCallerStoreValue {
  readonly sessionId: string;
  readonly canOperate: boolean;
  /** True for RPCs that write SAP or worktree state; those fail closed without a live thread. */
  readonly isMutating?: boolean | undefined;
  readonly caller:
    | {
        readonly workspaceId?: string | undefined;
        readonly threadId?: string | undefined;
      }
    | undefined;
}

export interface SapAdeWorkspacePort extends WorkspacePort {
  readonly createWorktree: (input: CreateWorktreeInput) => Promise<{
    readonly workspaceId: string;
    readonly worktreePath: string;
    readonly branch: string;
  }>;
  readonly registerPendingWorktree: (input: {
    readonly workspaceId?: string | undefined;
    readonly worktreePath: string;
    readonly projectId: string;
    readonly name: string;
    readonly branch?: string | null | undefined;
  }) => void;
  readonly emitWorkspaceChanged: (event?: { readonly workspaceId?: string }) => void;
  readonly emitWorkspaceRemoved: (event: {
    readonly workspaceId?: string;
    readonly workspaceListId?: string;
  }) => void;
}

/** The per-request focus the HTTP seam pins, so concurrent browser tabs never share a caller. */
export const sapAdeRpcCallerStore =
  new NodeAsyncHooks.AsyncLocalStorage<SapAdeRpcCallerStoreValue>();

export const runWithSapAdeRpcCaller = <T>(
  value: SapAdeRpcCallerStoreValue,
  run: () => Promise<T>,
): Promise<T> => sapAdeRpcCallerStore.run(value, run);

const WSL_UNC_PATTERN = /^[\\/]{2}wsl(?:\$|\.localhost)[\\/]/i;
const HOSTLESS_IDENTITY_PATTERN = /^identity:wt2:([^:]+):[^:]+$/;

export const defaultIsWslUncPath = (path: string): boolean => WSL_UNC_PATTERN.test(path);

export const canonicalWorkspacePath = (path: string): string => {
  try {
    return NodeFS.realpathSync.native(path);
  } catch {
    return NodePath.resolve(path);
  }
};

export const workspaceIdForPath = (path: string): string =>
  `wt:${NodeCrypto.createHash("sha256").update(path).digest("hex").slice(0, 24)}`;

const slugify = (value: string): string => {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length === 0 ? "worktree" : slug.slice(0, 60);
};

const stripHeadsRef = (branch: string): string =>
  branch.startsWith("refs/heads/") ? branch.slice("refs/heads/".length) : branch;

/**
 * Maps T3 projects and thread worktrees into core workspace refs, and verifies the active
 * request's tab still points at the worktree it claims before a write is confirmed.
 */
export function createSapAdeWorkspacePort(
  options: SapAdeWorkspacePortOptions,
): SapAdeWorkspacePort {
  const changedListeners = new Set<
    (event?: { readonly workspaceId?: string }) => unknown | Promise<unknown>
  >();
  const removedListeners = new Set<
    (event: {
      readonly workspaceId?: string;
      readonly workspaceListId?: string;
    }) => unknown | Promise<unknown>
  >();
  const pendingWorktrees = new Map<string, WorkspaceRef>();
  const isWsl = options.isWslUncPath ?? defaultIsWslUncPath;

  const activeProjects = async (): Promise<ReadonlyArray<SapAdeProjectRecordView>> =>
    (await options.projectStore.list()).filter((project) => !project.deletedAt);

  const activeThreads = async (): Promise<ReadonlyArray<SapAdeThreadRecordView>> =>
    (await options.projectionStore.listActiveThreads()).filter(
      (thread) => !thread.deletedAt && !thread.archivedAt,
    );

  const projectRef = (project: SapAdeProjectRecordView): ProjectRef => {
    const path = canonicalWorkspacePath(project.workspaceRoot);
    return {
      id: project.id,
      name: project.title,
      path,
      kind: "git",
      hostId: isWsl(path) ? "wsl" : "local",
      hidden: false,
    };
  };

  const listWorkspaces = async (): Promise<{
    readonly workspaces: readonly WorkspaceRef[];
    readonly truncated: boolean;
  }> => {
    const projects = await activeProjects();
    const threads = await activeThreads();
    const byPath = new Map<string, WorkspaceRef>();
    for (const project of projects) {
      const path = canonicalWorkspacePath(project.workspaceRoot);
      if (isWsl(path)) continue;
      byPath.set(path, {
        id: workspaceIdForPath(path),
        kind: "repo",
        path,
        hostId: "local",
        projectId: project.id,
        name: project.title,
        displayName: project.title,
        branch: null,
      });
    }
    for (const thread of threads) {
      if (thread.worktreePath === null) continue;
      const path = canonicalWorkspacePath(thread.worktreePath);
      pendingWorktrees.delete(path);
      if (isWsl(path)) continue;
      byPath.set(path, {
        id: workspaceIdForPath(path),
        kind: "worktree",
        path,
        hostId: "local",
        projectId: thread.projectId,
        name: thread.title,
        displayName: thread.title,
        branch: thread.branch,
      });
    }
    for (const [path, pending] of pendingWorktrees) {
      if (!NodeFS.existsSync(path)) {
        pendingWorktrees.delete(path);
        continue;
      }
      if (!byPath.has(path)) {
        byPath.set(path, pending);
      }
    }
    return { workspaces: [...byPath.values()], truncated: false };
  };

  return {
    async listProjects() {
      const projects = await activeProjects();
      return { projects: projects.map(projectRef), truncated: false };
    },

    async listWorkspaces() {
      return listWorkspaces();
    },

    async readFocusedContext(): Promise<FocusedWorkspaceContext | null> {
      const store = sapAdeRpcCallerStore.getStore();
      if (store === undefined) return null;
      if (store.isMutating === true && !store.canOperate) return null;
      const requested = store.caller?.workspaceId;
      if (requested === undefined || requested.length === 0) return null;
      const threadId = store.caller?.threadId;
      const { workspaces, truncated } = await listWorkspaces();
      if (truncated) return null;

      const matchInWorkspaces = () => {
        const canonicalRequested = canonicalWorkspacePath(requested);
        return workspaces.find(
          (workspace) => workspace.id === requested || workspace.path === canonicalRequested,
        );
      };

      let expectedPath: string;
      if (threadId !== undefined) {
        const thread = (await activeThreads()).find((candidate) => candidate.id === threadId);
        if (thread !== undefined) {
          const project = (await activeProjects()).find(
            (candidate) => candidate.id === thread.projectId,
          );
          if (project === undefined) return null;
          expectedPath = canonicalWorkspacePath(thread.worktreePath ?? project.workspaceRoot);
        } else {
          // Allow /sap/new bootstrap RPCs while the client draft thread is not yet persisted.
          const match = matchInWorkspaces();
          if (match?.path === undefined || !pendingWorktrees.has(match.path)) return null;
          expectedPath = match.path;
        }
      } else {
        const match = matchInWorkspaces();
        if (match?.path === undefined) return null;
        // A mutation without a thread fails closed unless this is a just-created pending worktree.
        if (store.isMutating === true && !pendingWorktrees.has(match.path)) return null;
        expectedPath = match.path;
      }

      if (isWsl(expectedPath)) return null;
      const expectedId = workspaceIdForPath(expectedPath);
      if (requested !== expectedId && canonicalWorkspacePath(requested) !== expectedPath) {
        return null;
      }
      const registered = workspaces.find(
        (workspace) => workspace.id === expectedId && workspace.path === expectedPath,
      );
      if (registered === undefined) return null;
      return {
        workspaceId: expectedId,
        hostId: registered.hostId === "wsl" ? "wsl" : "local",
      };
    },

    resolveWorkspaceHost(context: FocusedWorkspaceContext | null | undefined): string | undefined {
      const encodedHost = HOSTLESS_IDENTITY_PATTERN.exec(context?.workspaceId ?? "")?.[1];
      if (encodedHost === undefined) return context?.hostId;
      try {
        return decodeURIComponent(encodedHost);
      } catch {
        return undefined;
      }
    },

    async createWorktree(input: CreateWorktreeInput): Promise<{
      readonly workspaceId: string;
      readonly worktreePath: string;
      readonly branch: string;
    }> {
      const project = (await activeProjects()).find(
        (candidate) => candidate.id === input.projectId,
      );
      if (project === undefined) {
        throw new Error("Project not found for SAP ADE worktree creation.");
      }
      const slug = slugify(input.name);
      const targetPath = NodePath.join(options.worktreesDir, slugify(project.title), slug);
      const baseBranch = input.baseBranch ?? "HEAD";
      const created = await options.git.createWorktree({
        projectCwd: project.workspaceRoot,
        branch: stripHeadsRef(baseBranch),
        newBranch: `sap/${slug}`,
        path: targetPath,
      });
      const canonicalPath = canonicalWorkspacePath(created.worktreePath);
      const workspaceId = workspaceIdForPath(canonicalPath);
      if (!isWsl(canonicalPath)) {
        pendingWorktrees.set(canonicalPath, {
          id: workspaceId,
          kind: "worktree",
          path: canonicalPath,
          hostId: "local",
          projectId: project.id,
          name: input.name,
          displayName: input.name,
          branch: created.branch,
        });
      }
      return { workspaceId, worktreePath: canonicalPath, branch: created.branch };
    },

    registerPendingWorktree(input): void {
      const canonicalPath = canonicalWorkspacePath(input.worktreePath);
      if (isWsl(canonicalPath) || !NodeFS.existsSync(canonicalPath)) return;
      if (pendingWorktrees.has(canonicalPath)) return;
      const workspaceId = input.workspaceId ?? workspaceIdForPath(canonicalPath);
      pendingWorktrees.set(canonicalPath, {
        id: workspaceId,
        kind: "worktree",
        path: canonicalPath,
        hostId: "local",
        projectId: input.projectId,
        name: input.name,
        displayName: input.name,
        branch: input.branch ?? null,
      });
    },

    async openWorkspace(workspaceId: string): Promise<boolean> {
      const { workspaces } = await listWorkspaces();
      const match = workspaces.find(
        (workspace) => workspace.id === workspaceId || workspace.path === workspaceId,
      );
      return match?.path !== undefined && NodeFS.existsSync(match.path);
    },

    onWorkspaceChanged(
      listener: (event?: { readonly workspaceId?: string }) => unknown | Promise<unknown>,
    ): () => void {
      changedListeners.add(listener);
      return () => {
        changedListeners.delete(listener);
      };
    },

    onWorkspaceRemoved(
      listener: (event: {
        readonly workspaceId?: string;
        readonly workspaceListId?: string;
      }) => unknown | Promise<unknown>,
    ): () => void {
      removedListeners.add(listener);
      return () => {
        removedListeners.delete(listener);
      };
    },

    emitWorkspaceChanged(event?: { readonly workspaceId?: string }): void {
      for (const listener of changedListeners) void listener(event);
    },

    emitWorkspaceRemoved(event: {
      readonly workspaceId?: string;
      readonly workspaceListId?: string;
    }): void {
      const canonicalEventPath =
        event.workspaceId !== undefined ? canonicalWorkspacePath(event.workspaceId) : undefined;
      for (const [path, entry] of pendingWorktrees) {
        if (entry.id === event.workspaceId || canonicalEventPath === entry.path) {
          pendingWorktrees.delete(path);
        }
      }
      for (const listener of removedListeners) void listener(event);
    },
  };
}
