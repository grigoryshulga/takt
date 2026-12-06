// @effect-diagnostics nodeBuiltinImport:off -- The facade probes the vendored UI models on disk before Effect starts.
import * as NodeFS from "node:fs";

const VENDOR_UI_MODELS = new URL("../vendor/ui-models/index.mjs", import.meta.url);

/** A SAP object reference shared by the repository tree and operation cards. */
export interface SapObjectRef {
  readonly type: string;
  readonly name: string;
  readonly packageName?: string;
}

export interface SapOperationSummary {
  readonly id: string;
  readonly status: string;
  readonly title?: string;
  readonly object?: SapObjectRef;
}

export interface SapProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly system?: string;
  readonly client?: string;
}

/** The pure view-model factories the UI keeps once the core vendor is synced. */
export interface SapAdeUiModels {
  readonly relativeTime?: (value: string | number | Date, now?: number) => string;
  readonly objectTaxonomy?: {
    readonly iconForObject?: (object: SapObjectRef) => string;
  };
  readonly diffDocument?: {
    readonly diffSuffix?: string;
  };
  readonly [model: string]: unknown;
}

export const isSapAdeUiModelsVendored = (): boolean => NodeFS.existsSync(VENDOR_UI_MODELS);

export const loadSapAdeUiModels = async (): Promise<SapAdeUiModels | null> => {
  if (!isSapAdeUiModelsVendored()) return null;
  return (await import(VENDOR_UI_MODELS.href)) as SapAdeUiModels;
};
