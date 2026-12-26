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
  readonly isMutating?: boolean | undefined;
  readonly caller:
    | { readonly workspaceId?: string | undefined; readonly threadId?: string | undefined }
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

export const sapAdeRpcCallerStore =
  new NodeAsyncHooks.AsyncLocalStorage<SapAdeRpcCallerStoreValue>();
export const runWithSapAdeRpcCaller = <T>(
  value: SapAdeRpcCallerStoreValue,
  run: () => Promise<T>,
): Promise<T> => sapAdeRpcCallerStore.run(value, run);

const WSL_UNC_RE = /^[\\/]{2}wsl(?:\$|\.localhost)[\\/]/i;
const HOSTLESS_ID_RE = /^identity:wt2:([^:]+):[^:]+$/;

export const defaultIsWslUncPath = (path: string): boolean => WSL_UNC_RE.test(path);
export const canonicalWorkspacePath = (path: string): string => {
  try {
    return NodeFS.realpathSync.native(path);
  } catch {
    return NodePath.resolve(path);
  }
};
export const workspaceIdForPath = (path: string): string =>
  `wt:${NodeCrypto.createHash("sha256").update(path).digest("hex").slice(0, 24)}`;

const slugify = (v: string): string =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "worktree";

export function createSapAdeWorkspacePort(
  options: SapAdeWorkspacePortOptions,
): SapAdeWorkspacePort {
  const changedListeners = new Set<(e?: { readonly workspaceId?: string }) => unknown>();
  const removedListeners = new Set<
    (e: { readonly workspaceId?: string; readonly workspaceListId?: string }) => unknown
  >();
  const pendingWorktrees = new Map<string, WorkspaceRef>();
  const isWsl = options.isWslUncPath ?? defaultIsWslUncPath;

  const activeProjects = async () =>
    (await options.projectStore.list()).filter((p) => !p.deletedAt);
  const activeThreads = async () =>
    (await options.projectionStore.listActiveThreads()).filter(
      (t) => !t.deletedAt && !t.archivedAt,
    );

  const listWorkspaces = async () => {
    const [projects, threads] = await Promise.all([activeProjects(), activeThreads()]);
    const byPath = new Map<string, WorkspaceRef>();
    for (const p of projects) {
      const path = canonicalWorkspacePath(p.workspaceRoot);
      if (!isWsl(path))
        byPath.set(path, {
          id: workspaceIdForPath(path),
          kind: "repo",
          path,
          hostId: "local",
          projectId: p.id,
          name: p.title,
          displayName: p.title,
          branch: null,
        });
    }
    for (const t of threads) {
      if (t.worktreePath === null) continue;
      const path = canonicalWorkspacePath(t.worktreePath);
      pendingWorktrees.delete(path);
      if (!isWsl(path))
        byPath.set(path, {
          id: workspaceIdForPath(path),
          kind: "worktree",
          path,
          hostId: "local",
          projectId: t.projectId,
          name: t.title,
          displayName: t.title,
          branch: t.branch,
        });
    }
    for (const [path, pending] of pendingWorktrees) {
      if (!NodeFS.existsSync(path)) pendingWorktrees.delete(path);
      else if (!byPath.has(path)) byPath.set(path, pending);
    }
    return { workspaces: [...byPath.values()], truncated: false };
  };

  return {
    async listProjects() {
      const projects = await activeProjects();
      return {
        projects: projects.map((p): ProjectRef => {
          const path = canonicalWorkspacePath(p.workspaceRoot);
          return {
            id: p.id,
            name: p.title,
            path,
            kind: "git",
            hostId: isWsl(path) ? "wsl" : "local",
            hidden: false,
          };
        }),
        truncated: false,
      };
    },
    listWorkspaces,
    async readFocusedContext(): Promise<FocusedWorkspaceContext | null> {
      const store = sapAdeRpcCallerStore.getStore();
      const requested = store?.caller?.workspaceId;
      if (!store || !requested || (store.isMutating === true && !store.canOperate)) return null;
      const { workspaces, truncated } = await listWorkspaces();
      if (truncated) return null;
      const matchWs = () =>
        workspaces.find((w) => w.id === requested || w.path === canonicalWorkspacePath(requested));

      let expectedPath: string;
      if (store.caller?.threadId !== undefined) {
        const thread = (await activeThreads()).find((c) => c.id === store.caller?.threadId);
        if (thread) {
          const project = (await activeProjects()).find((c) => c.id === thread.projectId);
          if (!project) return null;
          expectedPath = canonicalWorkspacePath(thread.worktreePath ?? project.workspaceRoot);
        } else {
          const match = matchWs();
          if (!match?.path || !pendingWorktrees.has(match.path)) return null;
          expectedPath = match.path;
        }
      } else {
        const match = matchWs();
        if (!match?.path || (store.isMutating === true && !pendingWorktrees.has(match.path)))
          return null;
        expectedPath = match.path;
      }
      if (isWsl(expectedPath)) return null;
      const expectedId = workspaceIdForPath(expectedPath);
      if (requested !== expectedId && canonicalWorkspacePath(requested) !== expectedPath)
        return null;
      const reg = workspaces.find((w) => w.id === expectedId && w.path === expectedPath);
      return reg
        ? { workspaceId: expectedId, hostId: reg.hostId === "wsl" ? "wsl" : "local" }
        : null;
    },
    resolveWorkspaceHost(ctx) {
      const encoded = HOSTLESS_ID_RE.exec(ctx?.workspaceId ?? "")?.[1];
      if (!encoded) return ctx?.hostId;
      try {
        return decodeURIComponent(encoded);
      } catch {
        return undefined;
      }
    },
    async createWorktree(input) {
      const project = (await activeProjects()).find((c) => c.id === input.projectId);
      if (!project) throw new Error("Project not found for SAP ADE worktree creation.");
      const slug = slugify(input.name);
      const base = (input.baseBranch ?? "HEAD").replace(/^refs\/heads\//, "");
      const created = await options.git.createWorktree({
        projectCwd: project.workspaceRoot,
        branch: base,
        newBranch: `sap/${slug}`,
        path: NodePath.join(options.worktreesDir, slugify(project.title), slug),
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
    registerPendingWorktree(input) {
      const canonicalPath = canonicalWorkspacePath(input.worktreePath);
      if (
        isWsl(canonicalPath) ||
        !NodeFS.existsSync(canonicalPath) ||
        pendingWorktrees.has(canonicalPath)
      )
        return;
      pendingWorktrees.set(canonicalPath, {
        id: input.workspaceId ?? workspaceIdForPath(canonicalPath),
        kind: "worktree",
        path: canonicalPath,
        hostId: "local",
        projectId: input.projectId,
        name: input.name,
        displayName: input.name,
        branch: input.branch ?? null,
      });
    },
    async openWorkspace(workspaceId) {
      const match = (await listWorkspaces()).workspaces.find(
        (w) => w.id === workspaceId || w.path === workspaceId,
      );
      return Boolean(match?.path && NodeFS.existsSync(match.path));
    },
    onWorkspaceChanged: (l) => {
      changedListeners.add(l);
      return () => {
        changedListeners.delete(l);
      };
    },
    onWorkspaceRemoved: (l) => {
      removedListeners.add(l);
      return () => {
        removedListeners.delete(l);
      };
    },
    emitWorkspaceChanged: (e) => {
      for (const l of changedListeners) void l(e);
    },
    emitWorkspaceRemoved: (e) => {
      const cPath = e.workspaceId ? canonicalWorkspacePath(e.workspaceId) : undefined;
      for (const [p, entry] of pendingWorktrees)
        if (entry.id === e.workspaceId || cPath === entry.path) pendingWorktrees.delete(p);
      for (const l of removedListeners) void l(e);
    },
  };
}
