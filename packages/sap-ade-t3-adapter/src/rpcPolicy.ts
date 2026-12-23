import { AuthOrchestrationOperateScope } from "@t3tools/contracts";

/**
 * 175 seam RPCs (168 core + host-owned `projectSettings.{get,set}`,
 * `uiContext.{get,set}`, `sync.{exportSnapshot,importSnapshot}`, and `diagnostics.collect`),
 * classified before core dispatch.
 */
export const SAP_ADE_RPC_METHODS = [
  "sap.agent.dismiss",
  "sap.agent.prepareReview",
  "sap.agent.reconcileReview",
  "sap.agent.reviewDiff",
  "sap.agent.submitReview",
  "sap.atc.check",
  "sap.atc.variants",
  "sap.attach",
  "sap.attachmentOptions",
  "sap.audit.list",
  "sap.binding.assignOwner",
  "sap.binding.get",
  "sap.binding.set",
  "sap.bindTransport",
  "sap.bindings.summary",
  "sap.bridge.prepareInstall",
  "sap.bridge.status",
  "sap.bugReports.checkGlab",
  "sap.bugReports.confirm",
  "sap.bugReports.get",
  "sap.bugReports.list",
  "sap.bugReports.reject",
  "sap.checkoutClass",
  "sap.classOverview",
  "sap.collisions",
  "sap.compare",
  "sap.compare.envs",
  "sap.context",
  "sap.create",
  "sap.createTransport",
  "sap.creationOptions",
  "sap.descriptions.prepare",
  "sap.descriptions.read",
  "sap.descriptions.save",
  "sap.diagnostics.collect",
  "sap.diff.approve",
  "sap.diff.openSource",
  "sap.diff.readSnapshot",
  "sap.diff.refresh",
  "sap.diff.reject",
  "sap.diff.rendered",
  "sap.dumps.list",
  "sap.dumps.read",
  "sap.editorBuffer",
  "sap.exportTransportStep",
  "sap.history.compare",
  "sap.history.export",
  "sap.history.list",
  "sap.hover.decode",
  "sap.jobs.list",
  "sap.local.allDiff",
  "sap.local.diff",
  "sap.local.format",
  "sap.local.list",
  "sap.local.merge",
  "sap.local.objectChanges",
  "sap.local.objectDiff",
  "sap.local.rollback.apply",
  "sap.local.rollback.preview",
  "sap.local.uncommitted",
  "sap.locks.status",
  "sap.navigation.outline",
  "sap.navigation.resolve",
  "sap.navigation.take",
  "sap.navigation.typeMetadata",
  "sap.objectDetails",
  "sap.openDiff",
  "sap.openLocal",
  "sap.operations.catalog",
  "sap.operations.confirm",
  "sap.operations.diff",
  "sap.operations.dismiss",
  "sap.operations.dryRun",
  "sap.operations.list",
  "sap.operations.prepare",
  "sap.operations.prepareBatch",
  "sap.operations.prepareRemaining",
  "sap.operations.preview",
  "sap.operations.read",
  "sap.operations.recovery.discard",
  "sap.operations.recovery.dismiss",
  "sap.operations.recovery.inspect",
  "sap.operations.recovery.list",
  "sap.package.change",
  "sap.package.info",
  "sap.policy.approveRelaxation",
  "sap.policy.rejectRelaxation",
  "sap.policy.status",
  "sap.pr.acceptSapState",
  "sap.pr.activity",
  "sap.pr.close",
  "sap.pr.comment",
  "sap.pr.diff",
  "sap.pr.diffFileContents",
  "sap.pr.get",
  "sap.pr.list",
  "sap.pr.merge",
  "sap.pr.postAtcRerun",
  "sap.pr.recheck",
  "sap.pr.reconcile",
  "sap.pr.replyThread",
  "sap.pr.resolveThread",
  "sap.pr.resumeMerge",
  "sap.pr.submitReview",
  "sap.pr.syncBaseline",
  "sap.pr.update",
  "sap.prepareTransportExport",
  "sap.projectSettings.get",
  "sap.projectSettings.set",
  "sap.publications.history",
  "sap.publications.objectDiff",
  "sap.publications.postAtcRerun",
  "sap.publish.diff",
  "sap.publish.prepare",
  "sap.publish.reconcile",
  "sap.publish.submit",
  "sap.refreshPackageTransport",
  "sap.repository.checkout",
  "sap.repository.children",
  "sap.repository.openSource",
  "sap.repository.search",
  "sap.repository.source",
  "sap.resetTransportCreation",
  "sap.settings",
  "sap.settingsArchitectureGet",
  "sap.settingsArchitectureSave",
  "sap.settingsBranches",
  "sap.settingsCatalog",
  "sap.settingsDeleteEnvironment",
  "sap.settingsDeleteProfile",
  "sap.settingsDetach",
  "sap.settingsDuplicateProfile",
  "sap.settingsImport",
  "sap.settingsSaveEnvironment",
  "sap.settingsSaveProfile",
  "sap.settingsSetAdapter",
  "sap.settingsSetAgentMcp",
  "sap.settingsSetBugReporting",
  "sap.settingsSetDefault",
  "sap.settingsSetPrWritingStyle",
  "sap.settingsTest",
  "sap.source.diff",
  "sap.source.prepare",
  "sap.source.reconcile",
  "sap.source.submit",
  "sap.sourceSearch",
  "sap.sync.exportSnapshot",
  "sap.sync.importSnapshot",
  "sap.table.data",
  "sap.transport",
  "sap.transport.importHistory",
  "sap.transportOptions",
  "sap.transportPackages",
  "sap.transports.inspect",
  "sap.transports.search",
  "sap.transports.trackerCreate",
  "sap.transports.trackerGet",
  "sap.transports.trackerList",
  "sap.transports.trackerScopes",
  "sap.uiContext.get",
  "sap.uiContext.set",
  "sap.unbindTransport",
  "sap.unit.run",
  "sap.view.classOverview",
  "sap.view.fmDiagnostics",
  "sap.view.openInspector",
  "sap.view.openSource",
  "sap.view.openTable",
  "sap.view.prepareDeleteEditorBuffer",
  "sap.view.prepareRevert",
  "sap.view.queryTable",
  "sap.view.unitRun",
  "sap.view.whereUsed",
  "sap.whereUsed",
  "sap.workspacePackages",
] as const;

export type SapAdeRpcMethod = (typeof SAP_ADE_RPC_METHODS)[number];

/** Reads that never touch SAP or worktree state, safe for any authenticated session. */
export const SAP_ADE_READ_ONLY_RPC_METHODS: ReadonlySet<string> = new Set([
  "sap.context",
  "sap.settings",
  "sap.settingsArchitectureGet",
  "sap.settingsBranches",
  "sap.creationOptions",
  "sap.attachmentOptions",
  "sap.audit.list",
  "sap.atc.check",
  "sap.atc.variants",
  "sap.operations.catalog",
  "sap.operations.dryRun",
  "sap.operations.read",
  "sap.operations.list",
  "sap.operations.preview",
  "sap.operations.recovery.list",
  "sap.operations.recovery.inspect",
  "sap.package.info",
  "sap.policy.status",
  "sap.bridge.status",
  "sap.bugReports.list",
  "sap.bugReports.get",
  "sap.bugReports.checkGlab",
  "sap.repository.children",
  "sap.repository.search",
  "sap.repository.source",
  "sap.objectDetails",
  "sap.whereUsed",
  "sap.sourceSearch",
  "sap.classOverview",
  "sap.editorBuffer",
  "sap.table.data",
  "sap.view.queryTable",
  "sap.view.classOverview",
  "sap.view.whereUsed",
  "sap.view.fmDiagnostics",
  "sap.history.list",
  "sap.publications.history",
  "sap.local.list",
  "sap.local.uncommitted",
  "sap.local.objectChanges",
  "sap.locks.status",
  "sap.navigation.outline",
  "sap.navigation.resolve",
  "sap.navigation.typeMetadata",
  "sap.collisions",
  "sap.transport",
  "sap.transport.importHistory",
  "sap.transportPackages",
  "sap.transports.inspect",
  "sap.transports.search",
  "sap.transports.trackerScopes",
  "sap.transports.trackerList",
  "sap.transports.trackerGet",
  "sap.dumps.list",
  "sap.dumps.read",
  "sap.workspacePackages",
  "sap.transportOptions",
  "sap.compare",
  "sap.compare.envs",
  "sap.hover.decode",
  "sap.descriptions.read",
  "sap.diff.readSnapshot",
  "sap.binding.get",
  "sap.bindings.summary",
  "sap.jobs.list",
  "sap.pr.list",
  "sap.pr.get",
  "sap.pr.activity",
  "sap.pr.diff",
  "sap.pr.diffFileContents",
  "sap.projectSettings.get",
  "sap.sync.exportSnapshot",
  "sap.uiContext.get",
  "sap.diagnostics.collect",
]);

/**
 * Mutations, writes, executions, and settings changes. Every one requires
 * `orchestration:operate`, and settings test/save/import are included because they
 * persist credentials or provider configuration.
 */
export const SAP_ADE_OPERATE_RPC_METHODS: ReadonlySet<string> = new Set(
  SAP_ADE_RPC_METHODS.filter((method) => !SAP_ADE_READ_ONLY_RPC_METHODS.has(method)),
);

export type SapAdeRpcAccess = "read-only" | "operate";

export const SAP_ADE_REQUIRED_OPERATE_SCOPE = AuthOrchestrationOperateScope;

/** `unknown` is a method outside the 175; the HTTP seam answers it with 404. */
export function classifySapAdeRpc(method: string): SapAdeRpcAccess | "unknown" {
  if (SAP_ADE_READ_ONLY_RPC_METHODS.has(method)) return "read-only";
  if (SAP_ADE_OPERATE_RPC_METHODS.has(method)) return "operate";
  return "unknown";
}

/**
 * ADR-0003: Human-only SAP PR lifecycle mutations that an agent caller must NEVER invoke.
 */
export const SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS: ReadonlySet<string> = new Set([
  "sap.pr.merge",
  "sap.pr.reconcile",
  "sap.pr.resumeMerge",
  "sap.pr.acceptSapState",
  "sap.pr.syncBaseline",
]);

export const SAP_ADE_HUMAN_ONLY_BINDING_RPC_METHODS: ReadonlySet<string> = new Set([
  "sap.binding.assignOwner",
]);

export function isSapAdeHumanOnlyRpc(method: string): boolean {
  return (
    SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS.has(method) ||
    SAP_ADE_HUMAN_ONLY_BINDING_RPC_METHODS.has(method)
  );
}

export function isAgentCallerSurface(caller: unknown): boolean {
  if (typeof caller !== "object" || caller === null) return false;
  const surface = (caller as { readonly surface?: unknown }).surface;
  return typeof surface === "string" && surface.trim().toLowerCase() === "agent";
}

export const isSapAdeRpcMethod = (method: string): method is SapAdeRpcMethod =>
  Object.hasOwn(SAP_ADE_METHOD_LOOKUP, method);

const SAP_ADE_METHOD_LOOKUP: Readonly<Record<string, true>> = Object.fromEntries(
  SAP_ADE_RPC_METHODS.map((method) => [method, true]),
);

export interface SapAdeRpcManifestEntry {
  readonly method: string;
  readonly access: SapAdeRpcAccess;
  readonly stateful?: boolean | undefined;
}

export interface SapAdeRpcPolicyResolver {
  classify(method: string): SapAdeRpcAccess | "unknown";
  isStateful(method: string): boolean;
  readonly methods: ReadonlySet<string>;
}

export const SAP_ADE_HOST_OWNED_RPC_MANIFEST: readonly SapAdeRpcManifestEntry[] = [
  { method: "sap.projectSettings.get", access: "read-only", stateful: false },
  { method: "sap.projectSettings.set", access: "operate", stateful: false },
  { method: "sap.sync.exportSnapshot", access: "read-only", stateful: false },
  { method: "sap.sync.importSnapshot", access: "operate", stateful: false },
  { method: "sap.uiContext.get", access: "read-only", stateful: false },
  { method: "sap.uiContext.set", access: "operate", stateful: false },
  { method: "sap.diagnostics.collect", access: "read-only", stateful: false },
];

const STATIC_STATEFUL_REVIEW_RPCS: ReadonlySet<string> = new Set([
  "sap.agent.submitReview",
  "sap.publish.submit",
  "sap.source.submit",
  "sap.diff.approve",
]);

export function isStaticStatefulReviewRpc(method: string): boolean {
  return STATIC_STATEFUL_REVIEW_RPCS.has(method);
}

export function createStaticSapAdeRpcPolicy(): SapAdeRpcPolicyResolver {
  const methods: ReadonlySet<string> = new Set(SAP_ADE_RPC_METHODS);
  return {
    classify: classifySapAdeRpc,
    isStateful: isStaticStatefulReviewRpc,
    methods,
  };
}

const isValidRpcAccess = (value: unknown): value is SapAdeRpcAccess =>
  value === "read-only" || value === "operate";

const NEVER_STATEFUL_RPCS: ReadonlySet<string> = new Set([
  "sap.agent.prepareReview",
  "sap.agent.reviewDiff",
  "sap.agent.reconcileReview",
  "sap.publish.prepare",
  "sap.publish.diff",
  "sap.publish.reconcile",
  "sap.source.prepare",
  "sap.source.diff",
  "sap.source.reconcile",
  "sap.pr.merge",
  "sap.pr.reconcile",
  "sap.pr.resumeMerge",
  "sap.pr.acceptSapState",
  "sap.pr.syncBaseline",
]);

export function createDynamicSapAdeRpcPolicy(
  manifest: readonly SapAdeRpcManifestEntry[],
  hostEntries: readonly SapAdeRpcManifestEntry[] = SAP_ADE_HOST_OWNED_RPC_MANIFEST,
): SapAdeRpcPolicyResolver {
  const entries = new Map<
    string,
    { readonly access: SapAdeRpcAccess; readonly stateful: boolean }
  >();

  const addEntry = (entry: SapAdeRpcManifestEntry | null | undefined) => {
    if (!entry || typeof entry !== "object") return;
    if (typeof entry.method !== "string") return;
    const method = entry.method.trim();
    if (method.length === 0 || method.startsWith("sap.taskClose.")) return;
    if (!isValidRpcAccess(entry.access)) return;
    entries.set(method, {
      access: entry.access,
      stateful: entry.stateful === true && !NEVER_STATEFUL_RPCS.has(method),
    });
  };

  for (const entry of manifest) {
    addEntry(entry);
  }
  for (const entry of hostEntries) {
    addEntry(entry);
  }

  const methods: ReadonlySet<string> = new Set(entries.keys());
  return {
    classify(method: string): SapAdeRpcAccess | "unknown" {
      return entries.get(method)?.access ?? "unknown";
    },
    isStateful(method: string): boolean {
      return entries.get(method)?.stateful === true;
    },
    methods,
  };
}
