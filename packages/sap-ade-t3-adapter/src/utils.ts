// oxlint-disable effecttsgo/node-builtin-import -- Shared Node filesystem helpers for host adapter modules.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { canonicalWorkspacePath, workspaceIdForPath } from "./ports/workspaceT3.ts";

export const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export const optStr = (v: unknown): string | undefined => {
  const s = str(v);
  return s || undefined;
};

export const omitUndef = <T extends Record<string, unknown>>(obj: T): Record<string, unknown> =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

export const safe = (fn: () => void): void => {
  try {
    fn();
  } catch {}
};

export const writeAtomicFile = (
  target: string,
  content: string,
  opts?: { readonly mode?: number; readonly dirMode?: number; readonly exclusive?: boolean },
): void => {
  const dir = NodePath.dirname(target);
  NodeFS.mkdirSync(dir, {
    recursive: true,
    ...(opts?.dirMode !== undefined ? { mode: opts.dirMode } : {}),
  });
  if (opts?.dirMode !== undefined) safe(() => NodeFS.chmodSync(dir, opts.dirMode!));
  const tmp = NodePath.join(dir, `.${NodePath.basename(target)}.${NodeCrypto.randomUUID()}.tmp`);
  try {
    NodeFS.writeFileSync(tmp, content, {
      encoding: "utf8",
      ...(opts?.mode !== undefined ? { mode: opts.mode } : {}),
      ...(opts?.exclusive ? { flag: "wx" } : {}),
    });
    NodeFS.renameSync(tmp, target);
    if (opts?.mode !== undefined) safe(() => NodeFS.chmodSync(target, opts.mode!));
  } catch (err) {
    safe(() => NodeFS.unlinkSync(tmp));
    throw err;
  }
};

export const collectProjectWorkspaceMatchers = (
  projectId: string | undefined,
  workspaceRoot: string | undefined,
  workspaces: ReadonlyArray<{
    readonly id: string;
    readonly projectId?: string | undefined;
    readonly path?: string | undefined;
  }>,
  threads: ReadonlyArray<{
    readonly projectId: string;
    readonly deletedAt?: string | null;
    readonly archivedAt?: string | null;
    readonly worktreePath: string | null;
  }>,
): { readonly paths: Set<string>; readonly wsIds: Set<string> } => {
  const paths = new Set<string>();
  const wsIds = new Set<string>();
  const addPath = (p?: string | null) => {
    const t = str(p);
    if (!t) return;
    const c = canonicalWorkspacePath(t);
    paths.add(c);
    wsIds.add(workspaceIdForPath(c));
  };
  addPath(workspaceRoot);
  if (projectId !== undefined) {
    for (const ws of workspaces)
      if (ws.projectId === projectId) {
        if (ws.id.trim()) wsIds.add(ws.id);
        addPath(ws.path);
      }
    for (const t of threads)
      if (t.projectId === projectId && !t.deletedAt && !t.archivedAt) addPath(t.worktreePath);
  }
  return { paths, wsIds };
};
