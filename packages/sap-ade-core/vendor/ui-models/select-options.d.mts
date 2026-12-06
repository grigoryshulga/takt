export declare const selectLimit = 500
export declare const orcaDefault = ':default'

export type Option = { value: string; label: string; disabled?: boolean }
export type BranchCatalog = { branches: string[]; currentBranch: string | null }

export declare function defaultLocalBranch(catalog: BranchCatalog): string

export declare function visibleOptions(
  options: Option[],
  query: string,
  selected: string,
  reserved?: number
): Option[]
