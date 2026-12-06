// Pure data contracts shared by the declarative panels and the trusted worker.
export declare const panelTypesVersion = 1

type Profile = { id: string; label: string; system: string; client: string }
type Baseline = { sha: string; paths: string[]; transport: string | null; recordedAt?: number }
export type TransportCreation = { text: string; number?: string; requestId?: string; createdAt?: string | number }

export type AgentTransport = {
  id: string; kind: 'transport'; state: 'pending'; text: string; packageName: string; createdAt?: string | number
}

export type AgentReview = {
  id: string; kind: 'review'; state: 'pending' | 'submitted'; name: string; title?: string; description: string
  transport: string | null; diagnostic?: string | null
  method?: string; diffStats?: { added: number; deleted: number }; createdAt?: string | number
}

export type Workspace = {
  workspaceId: string; profile: Profile; transports: string[]; baselines?: Record<string, Baseline>
  transportCreation?: TransportCreation
  agentRequests?: (AgentTransport | AgentReview)[]
}

export type AttachableWorktree = { workspaceId: string; name: string; branch: string }
export type AvailableProfile = Profile & { baseUrl?: string; verification?: string }
export type TransportStatus = 'D' | 'R'
export type TransportAddMode = 'list' | 'manual' | 'create'
export type TransportOptions = { transports: { number: string; text: string }[]; limitReached: boolean }
export type TransportDraft = { text: string; packageName: string }
export type MainTab = 'objects' | 'transports' | 'approvals'
export type ExportPlan = { id: string; total: number; unsupported: number }

export type ExportStep = {
  type: string; name: string; status: 'saved' | 'present' | 'blocked' | 'failed'; message?: string; warnings: string[]
}

export type ExportReport = {
  number: string; total: number; processed: number; saved: number; present: number; blocked: number; failed: number
  unsupported: number; warnings: number; notes: string[]
}

export type Checkout = { warnings: string[] } & (
  { status: 'ready'; created: boolean; baseline: Baseline } |
  { status: 'blocked'; message: string; diffOpenError?: string }
)

export type StatusArea = 'attachment' | 'transports' | 'object'

/** Package or transport inventory read shown by the object view. */
export type ChangesRead = { kind: 'packages' } | { kind: 'transport'; number: string }

export type Pending =
  | { kind: 'attachmentCatalog' }
  | { kind: 'createTransport' }
  | { kind: 'transportExport'; number: string; done: number; total: number }
  | ChangesRead
  | { kind: 'diff'; key: string }
  | { kind: 'status'; area: StatusArea; label: string }

export type RunPanelAction = (
  pending: Pending,
  action: (isCurrent: () => boolean) => Promise<void>,
  workspaceBound?: boolean,
  rethrow?: boolean
) => Promise<void>

export type DiffReviewProof = { token: string; reviewDigest: string; canApprove: boolean }

export type Collision = {
  objectType: string; objectName: string; methods?: string[]
  siblingWorkspaceId: string; siblingName: string; siblingBranch: string | null; paths: string[]
}

export type CollisionReport = { collisions: Collision[]; scannedWorktrees: number }
