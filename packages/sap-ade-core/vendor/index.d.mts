import type {
  CorePathsConfig, FocusedWorkspaceContext, SapAdeCoreInstance, SapAdeCoreOptions, WorkspaceRef
} from './ports.js'

export type {
  CorePathsConfig, FocusedWorkspaceContext, SapAdeCoreInstance, SapAdeCoreOptions, SapAdePorts, WorkspaceRef
} from './ports.js'

export declare const coreVersion: string

export declare function createSapAdeCore(options: SapAdeCoreOptions & {
  readonly mcpLauncher?: string
}): SapAdeCoreInstance

export declare function reviewOutcomeState(state: string): 'confirmed' | 'partial_stopped' | 'unknown'

export declare function storageKey(id: string): string

export declare function findFocusedWorkspace(
  catalog: { readonly workspaces: readonly WorkspaceRef[]; readonly truncated: boolean },
  current: FocusedWorkspaceContext | null | undefined,
  resolveHost?: (context: FocusedWorkspaceContext | null | undefined) => string | undefined
): WorkspaceRef | null

export declare const DEFAULT_CORE_CONFIG: CorePathsConfig
export declare const ORCA_COMPAT_CONFIG: CorePathsConfig
export declare function resolveCoreConfig(overrides?: Partial<CorePathsConfig>): CorePathsConfig
