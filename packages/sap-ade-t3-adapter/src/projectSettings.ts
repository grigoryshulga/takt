// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { SapPrWritingStyleConfig } from "@sap-ade/core/ports";
import { resolveSapAtcGatePolicy } from "./atcGatePolicy.ts";
import { canonicalWorkspacePath } from "./ports/workspaceT3.ts";
import type {
  SapProjectSettings,
  SapProjectSettingsGetParams,
  SapProjectSettingsSetParams,
  SapUiPreferences,
  SapWorkflowSettings,
} from "./protocol.ts";
import { normalizeSapPrWritingStyle, sanitizeSapPrWritingStyle } from "./prWritingStyle.ts";

export const DEFAULT_SAP_WORKFLOW_SETTINGS: SapWorkflowSettings = {
  atcGateMode: "block",
  atcGateThreshold: "p1",
  atcGateAction: "block",
  atcCheckVariant: "",
  architectureRulesEnabled: true,
  architectureRulesPath: "sap-architecture.json",
  abapUnitGateMode: "warn",
  autoGroupEnabled: true,
  autoGroupMode: "jira_cts",
  autoSettleTrigger: "off",
  autoSettleAction: "settle_archive",
  agentSyncEnabled: true,
  concurrentEditMode: "pause_warn",
};

export const DEFAULT_SAP_UI_PREFERENCES: SapUiPreferences = {
  diffLayout: "unified",
  se16RowLimit: 50,
  collapsePublicationSteps: true,
};

interface StoredProjectEntry {
  readonly projectId: string | null;
  readonly workspaceRoot: string | null;
  readonly isSapRepository: boolean;
  readonly defaultProfileId: string | null;
  readonly autoAttachWorktrees: boolean;
  readonly workflow?: SapWorkflowSettings | undefined;
  readonly ui?: SapUiPreferences | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
  readonly updatedAt: string;
}

interface ProjectSettingsDoc {
  readonly schemaVersion: 1;
  readonly projectsById: Record<string, StoredProjectEntry>;
  readonly projectsByRoot: Record<string, StoredProjectEntry>;
  readonly detachedWorkspaces: Record<
    string,
    {
      readonly workspaceId: string;
      readonly worktreePath: string | null;
      readonly detachedAt: string;
    }
  >;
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

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const optId = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const optRoot = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? canonicalWorkspacePath(v.trim()) : null;
const nowIso = (): string => new Date().toISOString(); // oxlint-disable-line effecttsgo/global-date -- persisted settings timestamp
const pick = <T>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;
const emptyDoc = (): ProjectSettingsDoc => ({
  schemaVersion: 1,
  projectsById: {},
  projectsByRoot: {},
  detachedWorkspaces: {},
});

export const normalizeSapWorkflowSettings = (
  raw: unknown,
  base: SapWorkflowSettings = DEFAULT_SAP_WORKFLOW_SETTINGS,
): SapWorkflowSettings => {
  if (!isRec(raw)) return base;
  const atc = resolveSapAtcGatePolicy(raw, base);
  return {
    ...atc,
    atcCheckVariant:
      typeof raw.atcCheckVariant === "string"
        ? raw.atcCheckVariant.trim().slice(0, 60)
        : base.atcCheckVariant,
    architectureRulesEnabled:
      typeof raw.architectureRulesEnabled === "boolean"
        ? raw.architectureRulesEnabled
        : base.architectureRulesEnabled,
    architectureRulesPath:
      typeof raw.architectureRulesPath === "string" && raw.architectureRulesPath.trim()
        ? raw.architectureRulesPath.trim().slice(0, 256)
        : base.architectureRulesPath,
    abapUnitGateMode: pick(
      raw.abapUnitGateMode,
      ["off", "warn", "block"] as const,
      base.abapUnitGateMode,
    ),
    autoGroupEnabled:
      typeof raw.autoGroupEnabled === "boolean" ? raw.autoGroupEnabled : base.autoGroupEnabled,
    autoGroupMode: pick(
      raw.autoGroupMode,
      ["jira_cts", "jira", "cts", "off"] as const,
      base.autoGroupMode,
    ),
    autoSettleTrigger: pick(
      raw.autoSettleTrigger,
      ["off", "after_test", "after_prod"] as const,
      base.autoSettleTrigger,
    ),
    autoSettleAction: pick(
      raw.autoSettleAction,
      ["settle", "settle_archive"] as const,
      base.autoSettleAction,
    ),
    agentSyncEnabled:
      typeof raw.agentSyncEnabled === "boolean" ? raw.agentSyncEnabled : base.agentSyncEnabled,
    concurrentEditMode: pick(
      raw.concurrentEditMode,
      ["pause_warn", "warn_only", "off"] as const,
      base.concurrentEditMode,
    ),
  };
};

export const normalizeSapUiPreferences = (
  raw: unknown,
  base: SapUiPreferences = DEFAULT_SAP_UI_PREFERENCES,
): SapUiPreferences =>
  isRec(raw)
    ? {
        diffLayout: pick(raw.diffLayout, ["unified", "split"] as const, base.diffLayout),
        se16RowLimit: pick(raw.se16RowLimit, [50, 100, 200, 500] as const, base.se16RowLimit),
        collapsePublicationSteps:
          typeof raw.collapsePublicationSteps === "boolean"
            ? raw.collapsePublicationSteps
            : base.collapsePublicationSteps,
      }
    : base;

const parseEntry = (raw: unknown): StoredProjectEntry | null => {
  if (!isRec(raw)) return null;
  const projectId = optId(raw.projectId);
  const workspaceRoot = optRoot(raw.workspaceRoot);
  if (!projectId && !workspaceRoot) return null;
  return {
    projectId,
    workspaceRoot,
    isSapRepository: raw.isSapRepository === true,
    defaultProfileId: optId(raw.defaultProfileId),
    autoAttachWorktrees: raw.autoAttachWorktrees === true,
    ...(isRec(raw.workflow) ? { workflow: normalizeSapWorkflowSettings(raw.workflow) } : {}),
    ...(isRec(raw.ui) ? { ui: normalizeSapUiPreferences(raw.ui) } : {}),
    ...(raw.prWritingStyle !== undefined
      ? { prWritingStyle: sanitizeSapPrWritingStyle(raw.prWritingStyle) }
      : {}),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
};

const readDoc = (filePath: string): ProjectSettingsDoc => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
    if (!isRec(parsed)) return emptyDoc();
    const doc = emptyDoc();
    if (isRec(parsed.projectsById)) {
      for (const [k, v] of Object.entries(parsed.projectsById)) {
        const e = parseEntry(v);
        const id = e?.projectId ?? optId(k);
        if (e && id) doc.projectsById[id] = { ...e, projectId: id };
      }
    }
    if (isRec(parsed.projectsByRoot)) {
      for (const [k, v] of Object.entries(parsed.projectsByRoot)) {
        const e = parseEntry(v);
        const root = e?.workspaceRoot ?? optRoot(k);
        if (e && root) doc.projectsByRoot[root] = { ...e, workspaceRoot: root };
      }
    }
    if (isRec(parsed.detachedWorkspaces)) {
      for (const [k, v] of Object.entries(parsed.detachedWorkspaces)) {
        if (!isRec(v)) continue;
        const workspaceId = optId(v.workspaceId) ?? optId(k);
        if (workspaceId)
          doc.detachedWorkspaces[workspaceId] = {
            workspaceId,
            worktreePath: optRoot(v.worktreePath),
            detachedAt: typeof v.detachedAt === "string" ? v.detachedAt : "",
          };
      }
    }
    return doc;
  } catch {
    return emptyDoc();
  }
};

const writeAtomic = (filePath: string, doc: ProjectSettingsDoc): void => {
  const dir = NodePath.dirname(filePath);
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    NodeFS.chmodSync(dir, 0o700);
  } catch {}
  const tmp = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  try {
    NodeFS.renameSync(tmp, filePath);
  } catch (err) {
    try {
      NodeFS.unlinkSync(tmp);
    } catch {}
    throw err;
  }
  try {
    NodeFS.chmodSync(filePath, 0o600);
  } catch {}
};

export const defaultSapProjectSettings = (
  query: SapProjectSettingsGetParams = {},
): SapProjectSettings => ({
  projectId: optId(query.projectId),
  workspaceRoot: optRoot(query.workspaceRoot),
  isSapRepository: false,
  defaultProfileId: null,
  autoAttachWorktrees: false,
  updatedAt: null,
});

export function classifySapContextBinding(data: unknown): SapContextBindingStatus {
  if (!isRec(data)) return "unbound";
  const ws = isRec(data.workspace) ? data.workspace : null;
  if (data.detached === true || ws?.detached === true) return "detached";
  if (data.bound === true) return "bound";
  const profile = isRec(data.profile) ? data.profile : isRec(ws?.profile) ? ws.profile : null;
  return profile && typeof profile.id === "string" && profile.id.trim() ? "bound" : "unbound";
}

export function createSapAdeProjectSettingsStore(
  options: SapAdeProjectSettingsStoreOptions,
): SapAdeProjectSettingsStore {
  const filePath = NodePath.resolve(options.filePath);
  let doc = readDoc(filePath);
  const persist = () => writeAtomic(filePath, doc);
  const toResult = (
    e: StoredProjectEntry,
    projectId = e.projectId,
    workspaceRoot = e.workspaceRoot,
  ): SapProjectSettings => ({
    projectId,
    workspaceRoot,
    isSapRepository: e.isSapRepository,
    defaultProfileId: e.defaultProfileId,
    autoAttachWorktrees: e.autoAttachWorktrees,
    ...(e.workflow ? { workflow: e.workflow } : {}),
    ...(e.ui ? { ui: e.ui } : {}),
    ...(e.prWritingStyle ? { prWritingStyle: e.prWritingStyle } : {}),
    updatedAt: e.updatedAt || null,
  });

  return {
    filePath,
    get(query) {
      const projectId = optId(query.projectId);
      const workspaceRoot = optRoot(query.workspaceRoot);
      const rawRoot =
        typeof query.workspaceRoot === "string" && query.workspaceRoot.trim()
          ? NodePath.resolve(query.workspaceRoot.trim())
          : null;
      const byId = projectId ? doc.projectsById[projectId] : undefined;
      const byRoot = workspaceRoot
        ? (doc.projectsByRoot[workspaceRoot] ??
          (rawRoot && rawRoot !== workspaceRoot ? doc.projectsByRoot[rawRoot] : undefined) ??
          [...Object.values(doc.projectsByRoot), ...Object.values(doc.projectsById)].find(
            (e) => e.workspaceRoot && canonicalWorkspacePath(e.workspaceRoot) === workspaceRoot,
          ))
        : undefined;
      const matched = byId ?? byRoot;
      return matched
        ? toResult(matched, projectId ?? matched.projectId, workspaceRoot ?? matched.workspaceRoot)
        : defaultSapProjectSettings({
            ...(projectId ? { projectId } : {}),
            ...(workspaceRoot ? { workspaceRoot } : {}),
          });
    },
    set(input) {
      const projectId = optId(input.projectId);
      const workspaceRoot = optRoot(input.workspaceRoot);
      if (!projectId && !workspaceRoot)
        throw new Error(
          "Укажите проект (projectId или workspaceRoot) для сохранения настроек SAP ADE.",
        );
      const existing =
        (projectId ? doc.projectsById[projectId] : undefined) ??
        (workspaceRoot ? doc.projectsByRoot[workspaceRoot] : undefined);
      const resolvedId = projectId ?? existing?.projectId ?? null;
      const resolvedRoot = workspaceRoot ?? existing?.workspaceRoot ?? null;
      const entry: StoredProjectEntry = {
        projectId: resolvedId,
        workspaceRoot: resolvedRoot,
        isSapRepository: input.isSapRepository === true,
        defaultProfileId: optId(input.defaultProfileId),
        autoAttachWorktrees: input.autoAttachWorktrees === true,
        ...(input.workflow !== undefined
          ? {
              workflow: normalizeSapWorkflowSettings(
                input.workflow,
                existing?.workflow ?? DEFAULT_SAP_WORKFLOW_SETTINGS,
              ),
            }
          : existing?.workflow
            ? { workflow: existing.workflow }
            : {}),
        ...(input.ui !== undefined
          ? { ui: normalizeSapUiPreferences(input.ui, existing?.ui ?? DEFAULT_SAP_UI_PREFERENCES) }
          : existing?.ui
            ? { ui: existing.ui }
            : {}),
        ...(input.prWritingStyle !== undefined
          ? { prWritingStyle: normalizeSapPrWritingStyle(input.prWritingStyle) }
          : existing?.prWritingStyle
            ? { prWritingStyle: existing.prWritingStyle }
            : {}),
        updatedAt: nowIso(),
      };
      if (resolvedId) doc.projectsById[resolvedId] = entry;
      if (resolvedRoot) doc.projectsByRoot[resolvedRoot] = entry;
      persist();
      return toResult(entry);
    },
    isWorktreeDetached(workspaceId, worktreePath) {
      const id = optId(workspaceId);
      if (id && doc.detachedWorkspaces[id]) return true;
      const p = optRoot(worktreePath);
      return (
        p !== null &&
        Object.values(doc.detachedWorkspaces).some(
          (e) =>
            e.worktreePath &&
            (e.worktreePath === p || canonicalWorkspacePath(e.worktreePath) === p),
        )
      );
    },
    markWorktreeDetached(workspaceId, worktreePath) {
      const id = optId(workspaceId);
      if (!id) return;
      doc.detachedWorkspaces[id] = {
        workspaceId: id,
        worktreePath: optRoot(worktreePath),
        detachedAt: nowIso(),
      };
      persist();
    },
    clearWorktreeDetached(workspaceId, worktreePath) {
      const id = optId(workspaceId);
      const p = optRoot(worktreePath);
      let changed = false;
      if (id && doc.detachedWorkspaces[id]) {
        delete doc.detachedWorkspaces[id];
        changed = true;
      }
      if (p)
        for (const [k, e] of Object.entries(doc.detachedWorkspaces))
          if (e.worktreePath === p) {
            delete doc.detachedWorkspaces[k];
            changed = true;
          }
      if (changed) persist();
    },
    reload() {
      doc = readDoc(filePath);
    },
  };
}
