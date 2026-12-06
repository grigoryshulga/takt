export type DiffApproval = {
  kind: 'method' | 'source' | 'operation'
  id: string
  systemLabel: string
  environmentTone?: 'dev' | 'qas' | 'prd' | 'neutral'
  transport?: string
  syntaxSummary?: string
  destructiveWarning?: string
  routeBlocked?: boolean
  canApprove: boolean
}

export type DiffFile = { name: string; path: string; [key: string]: unknown }

export type DiffSnapshot = {
  version: 1
  workspaceId?: string
  token?: string
  reviewDigest?: string
  target?: { name?: string; type?: string; [key: string]: unknown }
  files?: DiffFile[]
  warnings?: unknown[]
  initialStep?: number
  approval?: DiffApproval
  sources?: unknown[]
  [key: string]: unknown
}

export declare const diffSuffix: '.sap-review.diff'

/**
 * Actionable snapshots carry a worker-issued token and reviewDigest alongside
 * workspaceId and target. The optional path identifies the local source.
 */
export declare function writeDiffDocument(
  metadata: Record<string, unknown> & { approval?: DiffApproval },
  patch: string,
  sources?: unknown[]
): string

export declare function readDiffDocument(text: string): DiffSnapshot & { patch: string }

export declare function reviewIdentity(
  snapshot: DiffSnapshot | null | undefined
): { workspaceId: string; token: string; reviewDigest: string } | undefined

// Diff SAP shows the snapshot file list as authored. Dependency order is fixed
// when the review document is written, so the viewer must never re-sort it.
export declare function orderedDiffFiles<T extends DiffFile>(
  files: readonly T[],
  parsed: readonly DiffFile[]
): { byPath: Map<string, DiffFile>; ordered: T[] }
