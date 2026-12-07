// @effect-diagnostics extendsNativeError:off -- The facade is imported before the Effect runtime and must stay framework-free.
import * as vendorCore from "../vendor/index.mjs";
import * as vendorMcp from "../vendor/mcp/index.mjs";

import type { SapAdeCoreInstance, SapAdeCoreOptions } from "./ports.ts";

export type * from "./ports.ts";

export interface SapAdeAgentToolDefinition {
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputSchema?: unknown;
  readonly annotations?: unknown;
}

export const isSapAdeAgentCatalogVendored = (): boolean =>
  typeof vendorMcp.listAgentTools === "function" || Array.isArray(vendorMcp.agentToolDefinitions);

/**
 * Reads the statically bundled MCP tool catalog from the synced core so packaged Electron
 * bundles (app.asar) never depend on runtime file URLs outside the server bundle.
 */
export const loadSapAdeAgentToolCatalog =
  async (): Promise<ReadonlyArray<SapAdeAgentToolDefinition> | null> => {
    const candidate =
      typeof vendorMcp.listAgentTools === "function"
        ? vendorMcp.listAgentTools()
        : vendorMcp.agentToolDefinitions;
    return Array.isArray(candidate) ? candidate : null;
  };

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
