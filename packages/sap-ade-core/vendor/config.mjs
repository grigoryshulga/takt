const freezeList = (items) => Object.freeze([...new Set(items.filter(Boolean))])

export const DEFAULT_CORE_CONFIG = Object.freeze({
  hostName: 'SAP ADE',
  mcpServerName: 'sap-ade-worktrees',
  diffDirectory: '.sap-ade-diffs',
  historyDirectory: '.sap-ade-history',
  viewDirectory: '.sap-ade-views',
  contextDirectory: '.sap-ade/context',
  contextSpillThresholdBytes: 8 * 1024,
  contextSpillMaxFiles: 50,
  contextSpillMaxAgeMs: 24 * 60 * 60 * 1000,
  mcpRoleProfile: 'full',
  publicationGitSubdir: 'sap-ade-publications',
  legacyPublicationGitSubdirs: Object.freeze(['orca-sap-publications']),
  credentialSnapshotDirName: '.sap-ade-credentials',
  credentialRedactionMarkers: Object.freeze(['.sap-ade-credentials', '.orca-sap-worktrees-credentials']),
  hiddenWorktreePrefixes: Object.freeze(['.sap-ade', '.sap-ade-', '.orca-sap-']),
  rollbackExcludedDirs: Object.freeze([
    '.sap-ade', '.sap-ade-diffs', '.sap-ade-history', '.sap-ade-views',
    '.orca-sap-diffs', '.orca-sap-history', '.orca-sap-views'
  ]),
  tempPrefixes: Object.freeze({ diff: 'sap-ade-diff-', merge3: 'sap-ade-merge3-' }),
  mcpUnixDirPrefix: 'sap-ade-worktrees',
  mcpDirectory: undefined,
  mcpWindowsPipePrefix: 'sap-ade-mcp-v1-',
  mcpWindowsPipeFlag: '--sap-ade-pipe',
  adapterBinDir: undefined,
  auditLogFile: 'audit.jsonl',
  policyFileName: '.sap-ade-policy.json'
})

export const ORCA_COMPAT_CONFIG = Object.freeze({
  ...DEFAULT_CORE_CONFIG,
  hostName: 'Orca',
  mcpServerName: 'orca-sap-worktrees',
  diffDirectory: '.orca-sap-diffs',
  historyDirectory: '.orca-sap-history',
  viewDirectory: '.orca-sap-views',
  publicationGitSubdir: 'orca-sap-publications',
  legacyPublicationGitSubdirs: Object.freeze(['sap-ade-publications']),
  credentialSnapshotDirName: '.orca-sap-worktrees-credentials',
  tempPrefixes: Object.freeze({ diff: 'orca-sap-diff-', merge3: 'orca-sap-merge3-' }),
  mcpUnixDirPrefix: 'orca-sap-worktrees',
  mcpWindowsPipePrefix: 'orca-sap-worktrees-mcp-v1-',
  mcpWindowsPipeFlag: '--orca-worktrees-pipe'
})

export function resolveCoreConfig(overrides = {}) {
  const merged = {
    ...DEFAULT_CORE_CONFIG,
    ...overrides,
    tempPrefixes: Object.freeze({
      ...DEFAULT_CORE_CONFIG.tempPrefixes,
      ...(overrides?.tempPrefixes ?? {})
    })
  }
  merged.credentialRedactionMarkers = freezeList([
    ...DEFAULT_CORE_CONFIG.credentialRedactionMarkers,
    ...(overrides?.credentialRedactionMarkers ?? []),
    merged.credentialSnapshotDirName
  ])
  const contextRootDir = typeof merged.contextDirectory === 'string'
    ? merged.contextDirectory.split('/').filter(Boolean)[0]
    : undefined
  merged.hiddenWorktreePrefixes = freezeList([
    ...DEFAULT_CORE_CONFIG.hiddenWorktreePrefixes,
    ...(overrides?.hiddenWorktreePrefixes ?? []),
    contextRootDir
  ])
  merged.rollbackExcludedDirs = freezeList([
    ...DEFAULT_CORE_CONFIG.rollbackExcludedDirs,
    ...(overrides?.rollbackExcludedDirs ?? []),
    merged.diffDirectory,
    merged.historyDirectory,
    merged.viewDirectory,
    contextRootDir
  ])
  merged.legacyPublicationGitSubdirs = freezeList([
    ...DEFAULT_CORE_CONFIG.legacyPublicationGitSubdirs,
    ...(overrides?.legacyPublicationGitSubdirs ?? [])
  ].filter((name) => name !== merged.publicationGitSubdir))
  return Object.freeze(merged)
}

// A host adapter binds its configuration once at startup. Core-internal
// singletons (adapter binary lookup, credential snapshot directory) read it so
// they follow the host's names without threading config through every call.
let activeHostConfig = DEFAULT_CORE_CONFIG

export function bindHostConfig(config) {
  activeHostConfig = config ?? DEFAULT_CORE_CONFIG
  return activeHostConfig
}

export const hostConfig = () => activeHostConfig
