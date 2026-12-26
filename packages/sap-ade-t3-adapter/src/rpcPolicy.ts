import { AuthOrchestrationOperateScope } from "@t3tools/contracts";

export type SapAdeRpcAccess = "read-only" | "operate";
export const SAP_ADE_REQUIRED_OPERATE_SCOPE = AuthOrchestrationOperateScope;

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
  { method: "sap.projectSettings.get", access: "read-only" },
  { method: "sap.projectSettings.set", access: "operate" },
  { method: "sap.sync.exportSnapshot", access: "read-only" },
  { method: "sap.sync.importSnapshot", access: "operate" },
  { method: "sap.uiContext.get", access: "read-only" },
  { method: "sap.uiContext.set", access: "operate" },
  { method: "sap.diagnostics.collect", access: "read-only" },
];

/** ADR-0003: Human-only SAP PR lifecycle mutations that an agent caller must NEVER invoke. */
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

export const isSapAdeHumanOnlyRpc = (method: string): boolean =>
  SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS.has(method) ||
  SAP_ADE_HUMAN_ONLY_BINDING_RPC_METHODS.has(method);

export const isAgentCallerSurface = (caller: unknown): boolean =>
  typeof caller === "object" &&
  caller !== null &&
  typeof (caller as { readonly surface?: unknown }).surface === "string" &&
  (caller as { readonly surface: string }).surface.trim().toLowerCase() === "agent";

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
  ...SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS,
]);

/** Fail-closed policy before Go sidecar handshake: only host-owned RPCs are allowed. */
export const createStaticSapAdeRpcPolicy = (): SapAdeRpcPolicyResolver =>
  createDynamicSapAdeRpcPolicy([], SAP_ADE_HOST_OWNED_RPC_MANIFEST);

export function createDynamicSapAdeRpcPolicy(
  manifest: readonly SapAdeRpcManifestEntry[],
  hostEntries: readonly SapAdeRpcManifestEntry[] = SAP_ADE_HOST_OWNED_RPC_MANIFEST,
): SapAdeRpcPolicyResolver {
  const entries = new Map<
    string,
    { readonly access: SapAdeRpcAccess; readonly stateful: boolean }
  >();
  for (const e of [...manifest, ...hostEntries]) {
    const m = typeof e?.method === "string" ? e.method.trim() : "";
    if (
      !m ||
      m.startsWith("sap.taskClose.") ||
      (e.access !== "read-only" && e.access !== "operate")
    )
      continue;
    entries.set(m, {
      access: e.access,
      stateful: e.stateful === true && !NEVER_STATEFUL_RPCS.has(m),
    });
  }
  return {
    classify: (m) => entries.get(m)?.access ?? "unknown",
    isStateful: (m) => entries.get(m)?.stateful === true,
    methods: new Set(entries.keys()),
  };
}
