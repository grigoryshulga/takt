export type GitChoice = { projectId: string; baseBranch: string }

type Draft = {
  label: string; system: string; client: string; baseUrl: string
  git: GitChoice | null
}

export type CredentialFiles = { userFile: string; passwordFile: string }

export type Profile = Draft & {
  id: string; allowedNamespaces?: string[]; verification: 'legacy' | 'verified' | 'unverified'; credentialMode: 'files' | 'stored'
} & Partial<CredentialFiles>

type Project = { id: string; name: string; path: string }

export declare const maxTimeoutSeconds = 300

export type Snapshot = {
  agentMcp?: boolean
  revision: number; timeoutSeconds: number; profiles: Profile[]; projects: Project[]; keyringAvailable: boolean
  projectsTruncated: boolean; defaultGit: GitChoice | null; legacyCount: number; legacyError: string | null
}

export type BoundProfile = { workspaceId: string; profile: Pick<Profile, 'id' | 'label' | 'system' | 'client'> }
export type System = { id: string; label: string; client: string }

export type Editor = {
  draft: Draft; original?: Profile; fromOutside: boolean
  manual: boolean; systems: System[] | null; tested: boolean
  credentialMode: Profile['credentialMode']; files: CredentialFiles; namespaces?: string
}

export type FieldName = Exclude<keyof Draft, 'git'>
export type Login = { user: string; password: string }
export type FieldErrors = Partial<Record<FieldName | keyof Login | keyof CredentialFiles | 'namespaces', string>>

export declare const defaultGateway: string
export declare const defaultSystem: string
export declare const emptyLogin: Login
export declare const blankDraft: Draft
export declare const verificationLabels: Readonly<Record<'legacy' | 'verified' | 'unverified', string>>

export declare const routeLabel: (profile: Draft) => string
export declare const systemKey: (system: System) => string
export declare const sameGit: (left: GitChoice | null, right: GitChoice | null) => boolean

export declare function sameRoute(left: Draft, right: Draft): boolean

export declare function profileFiles(profile?: Profile): CredentialFiles

export declare function credentialsChanged(current: Editor, currentLogin: Login): boolean

export declare function applySelectedSystem(system: System, previous: Draft, systems: System[] | null): Draft

export declare function gatewayError(rawUrl: string): string | undefined

export declare function grantsNamespaceAccess(current: Editor): boolean

export declare function namespacesChanged(current: Editor): boolean

export declare function validateProfileDraft(current: Editor, currentLogin: Login): FieldErrors

export declare function buildProfileInput(current: Editor, currentLogin: Login): Record<string, unknown>

export declare function isDraftDirty(current: Editor, currentLogin: Login): boolean

export declare function rebaseProfileEditor(
  current: Editor,
  currentLogin: Login,
  previousRevision: number,
  next: Snapshot
): { editor?: Editor; error?: string }
