// @effect-diagnostics extendsNativeError:off -- The facade is imported before the Effect runtime and must stay framework-free.
import * as vendorCore from "../vendor/index.mjs";
import * as vendorMcp from "../vendor/mcp/index.mjs";

import type { SapAdeCoreInstance, SapAdeCoreOptions, SapAdeMcpRoleProfile } from "./ports.ts";

export type * from "./ports.ts";

export interface SapAdeAgentToolDefinition {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema?: unknown;
  readonly annotations?: unknown;
}

export interface SapAdeMcpSpillInput {
  readonly worktreeRoot: string;
  readonly tool: string;
  readonly input?: Record<string, unknown> | undefined;
  readonly value: unknown;
  readonly thresholdBytes?: number | boolean | null | undefined;
  readonly contextDirectory?: string | undefined;
  readonly maxFiles?: number | undefined;
  readonly maxAgeMs?: number | undefined;
  readonly previewMaxChars?: number | undefined;
  readonly previewMaxLines?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface SapAdeMcpSpillOutcome {
  readonly spilled: boolean;
  readonly value: unknown;
}

export const isSapAdeAgentCatalogVendored = (): boolean =>
  typeof vendorMcp.listAgentTools === "function" || Array.isArray(vendorMcp.agentToolDefinitions);

/**
 * Reads the statically bundled MCP tool catalog from the synced core so packaged Electron
 * bundles (app.asar) never depend on runtime file URLs outside the server bundle.
 */
export const loadSapAdeAgentToolCatalog = async (
  profile?: SapAdeMcpRoleProfile,
): Promise<ReadonlyArray<SapAdeAgentToolDefinition> | null> => {
  const candidate =
    typeof vendorMcp.listAgentTools === "function"
      ? vendorMcp.listAgentTools(profile === undefined ? undefined : { profile })
      : vendorMcp.agentToolDefinitions;
  return Array.isArray(candidate) ? candidate : null;
};

export const resolveSapAdeSpillThresholdBytes = (
  value?: unknown,
  env?: Record<string, string | undefined>,
): number => vendorMcp.resolveSpillThresholdBytes(value, env);

export const spillSapAdeMcpPayload = (
  options: SapAdeMcpSpillInput,
): Promise<SapAdeMcpSpillOutcome> =>
  vendorMcp.spillMcpPayload({
    worktreeRoot: options.worktreeRoot,
    tool: options.tool,
    value: options.value,
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.thresholdBytes === undefined ? {} : { thresholdBytes: options.thresholdBytes }),
    ...(options.contextDirectory === undefined
      ? {}
      : { contextDirectory: options.contextDirectory }),
    ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
    ...(options.maxAgeMs === undefined ? {} : { maxAgeMs: options.maxAgeMs }),
    ...(options.previewMaxChars === undefined ? {} : { previewMaxChars: options.previewMaxChars }),
    ...(options.previewMaxLines === undefined ? {} : { previewMaxLines: options.previewMaxLines }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

export class SapAdeCoreUnavailableError extends Error {
  readonly code = "sap_ade_core_unavailable" as const;

  constructor() {
    super(
      "The SAP ADE core runtime is not vendored. Run `node scripts/sap-ade/sync-core.mjs` and install again.",
    );
    this.name = "SapAdeCoreUnavailableError";
  }
}

export interface SapAdeCoreVendorModule {
  readonly createSapAdeCore: (options: SapAdeCoreOptions) => SapAdeCoreInstance;
}

export const isSapAdeCoreVendored = (): boolean =>
  typeof vendorCore.createSapAdeCore === "function";

export const loadSapAdeCoreVendor = async (): Promise<SapAdeCoreVendorModule | null> => {
  if (!isSapAdeCoreVendored()) return null;
  return vendorCore as unknown as SapAdeCoreVendorModule;
};

/**
 * Creates the core instance directly from the statically bundled vendored runtime.
 */
export function createSapAdeCore(options: SapAdeCoreOptions): SapAdeCoreInstance {
  if (!isSapAdeCoreVendored()) {
    throw new SapAdeCoreUnavailableError();
  }
  return (vendorCore as unknown as SapAdeCoreVendorModule).createSapAdeCore(options);
}
