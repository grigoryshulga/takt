import * as vendorUiModels from "../vendor/ui-models/index.mjs";

export * from "../vendor/ui-models/index.mjs";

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
export type SapAdeUiModels = typeof vendorUiModels & {
  readonly relativeTime?: (value: string | number | Date, now?: number) => string;
  readonly objectTaxonomy?: {
    readonly iconForObject?: (object: SapObjectRef) => string;
  };
  readonly diffDocument?: {
    readonly diffSuffix?: string;
  };
  readonly [model: string]: unknown;
};

export const isSapAdeUiModelsVendored = (): boolean => true;

export const loadSapAdeUiModels = async (): Promise<SapAdeUiModels | null> => vendorUiModels;
