export interface CorePathsConfig {
  readonly hostName: string
  readonly mcpServerName: string
  readonly diffDirectory: string
  readonly historyDirectory: string
  readonly viewDirectory: string
  readonly contextDirectory: string
  readonly contextSpillThresholdBytes: number
  readonly contextSpillMaxFiles: number
  readonly contextSpillMaxAgeMs: number
  readonly mcpRoleProfile: 'full' | 'read-only' | 'abap-author' | 'cts-ops'
  readonly publicationGitSubdir: string
  readonly legacyPublicationGitSubdirs: readonly string[]
  readonly credentialSnapshotDirName: string
  readonly credentialRedactionMarkers: readonly string[]
  readonly hiddenWorktreePrefixes: readonly string[]
  readonly rollbackExcludedDirs: readonly string[]
  readonly tempPrefixes: {
    readonly diff: string
    readonly merge3: string
  }
  readonly mcpUnixDirPrefix: string
  readonly mcpDirectory?: string
  readonly mcpWindowsPipePrefix: string
  readonly mcpWindowsPipeFlag: '--sap-ade-pipe' | '--orca-worktrees-pipe'
  readonly adapterBinDir?: string
  readonly auditLogFile: string
  readonly policyFileName: string
}

export declare const DEFAULT_CORE_CONFIG: CorePathsConfig

export declare const ORCA_COMPAT_CONFIG: CorePathsConfig

export declare function resolveCoreConfig(overrides?: Partial<CorePathsConfig>): CorePathsConfig
