import type { CorePathsConfig, SapAdePorts } from '../ports.js'

export interface AgentMcpActions {
  open(worktreeRoot: string): Promise<{ path: string; workspaceId: string; profile: Record<string, unknown> | null }>
  call(scope: unknown, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<unknown>
  timeoutMs(scope?: unknown): Promise<number>
}

export interface AgentMcpSocket {
  readonly destroyed: boolean
  readonly writableLength: number
  write(chunk: string): unknown
  on(event: string, listener: (...args: unknown[]) => void): unknown
  once(event: string, listener: (...args: unknown[]) => void): unknown
  destroy(): void
}

export interface AgentMcpToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  readonly annotations: { readonly readOnlyHint: boolean; readonly destructiveHint: boolean }
}

export interface AgentMcpLifecycleOptions {
  readonly ports: SapAdePorts
  readonly config?: Partial<CorePathsConfig>
  readonly actions: AgentMcpActions
  readonly launcher?: string
}

export interface AgentMcpLifecycle {
  start(): () => Promise<void>
}

export type McpRoleProfile = 'full' | 'read-only' | 'abap-author' | 'cts-ops'

export interface AgentMcpContextSpillOptions {
  readonly thresholdBytes?: number | boolean | null | ((scope: unknown, tool: string) => number | boolean | null | Promise<number | boolean | null>)
  readonly contextDirectory?: string
  readonly maxFiles?: number
  readonly maxAgeMs?: number
  readonly previewMaxChars?: number
  readonly previewMaxLines?: number
  readonly env?: Record<string, string | undefined>
  readonly resolveWorktreeRoot?: (scope: unknown) => string | undefined
  readonly now?: () => number
}

export interface AgentMcpSpilledResult {
  readonly spilled: true
  readonly tool: string
  readonly id: string
  readonly filePath: string
  readonly sapUri?: string
  readonly sizeBytes: number
  readonly payloadBytes: number
  readonly format: 'json' | 'abap' | 'txt'
  readonly metadata: Record<string, unknown>
  readonly preview: string
  readonly hint: string
}

export interface AgentMcpRequestOptions {
  readonly scope?: unknown
  readonly call: (scope: unknown, tool: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
  readonly timeoutMs?: (scope?: unknown) => Promise<number>
  readonly signal?: AbortSignal
  readonly serverName?: string
  readonly profile?: McpRoleProfile | ((scope?: unknown) => McpRoleProfile | Promise<McpRoleProfile>)
  readonly contextSpill?: boolean | AgentMcpContextSpillOptions
}

export interface AgentMcpResultContent {
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly structuredContent?: unknown
  readonly isError?: boolean
}

export interface AgentMcpJsonRpcResponse {
  readonly jsonrpc: '2.0'
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string }
}

export declare const agentToolNames: readonly string[]

export declare const DEFAULT_MCP_ROLE_PROFILE: McpRoleProfile

export declare const MCP_ROLE_PROFILES: readonly McpRoleProfile[]

export declare const MCP_ROLE_PROFILE_TOOLS: Readonly<Record<McpRoleProfile, readonly string[]>>

export declare const DEFAULT_CONTEXT_SPILL_THRESHOLD_BYTES: number
export declare const DEFAULT_CONTEXT_DIRECTORY: string
export declare const DEFAULT_CONTEXT_MAX_FILES: number
export declare const DEFAULT_CONTEXT_MAX_AGE_MS: number
export declare const DEFAULT_PREVIEW_MAX_CHARS: number
export declare const DEFAULT_PREVIEW_MAX_LINES: number

export declare const agentToolDefinitions: readonly AgentMcpToolDefinition[]

export declare function parseMcpRoleProfile(value: unknown): McpRoleProfile | null

export declare function isMcpRoleProfile(value: unknown): value is McpRoleProfile

export declare function normalizeMcpRoleProfile(value: unknown, fallback?: McpRoleProfile): McpRoleProfile

export declare function isToolAllowedInProfile(name: string, profile?: McpRoleProfile | string): boolean

export declare function filterAgentToolsByProfile<T extends { readonly name: string }>(
  definitions: readonly T[],
  profile?: McpRoleProfile | string
): T[]

export declare function listAgentTools(options?: { readonly profile?: McpRoleProfile | string } | McpRoleProfile | string): AgentMcpToolDefinition[]

export declare function agentToolMatches(
  name: string,
  args: unknown,
  options?: { readonly profile?: McpRoleProfile | string }
): boolean

export declare function resolveSpillThresholdBytes(
  value?: unknown,
  env?: Record<string, string | undefined>,
  fallback?: number
): number

export declare function isSpilledMcpResult(value: unknown): value is AgentMcpSpilledResult

export declare function buildSpillSapUri(tool: string, input?: Record<string, unknown>, value?: unknown): string | undefined

export declare function extractSpillMetadata(
  tool: string,
  input?: Record<string, unknown>,
  value?: unknown,
  fileInfo?: { readonly lineCount?: number }
): Record<string, unknown>

export declare function buildSpillPreviewText(
  content: string,
  options?: { readonly maxChars?: number; readonly maxLines?: number }
): string

export declare function pruneContextArtifacts(
  directory: string,
  options?: { readonly maxFiles?: number; readonly maxAgeMs?: number; readonly now?: number; readonly keepFilename?: string }
): Promise<{ readonly removed: string[] }>

export declare function cleanupContextDirectory(
  worktreeRoot: string,
  options?: { readonly contextDirectory?: string; readonly maxFiles?: number; readonly maxAgeMs?: number; readonly removeAll?: boolean; readonly now?: number }
): Promise<{ readonly removed: string[] }>

export declare function spillMcpPayload(options: {
  readonly worktreeRoot: string
  readonly tool: string
  readonly input?: Record<string, unknown>
  readonly value: unknown
  readonly thresholdBytes?: number | boolean | null
  readonly contextDirectory?: string
  readonly maxFiles?: number
  readonly maxAgeMs?: number
  readonly previewMaxChars?: number
  readonly previewMaxLines?: number
  readonly now?: () => number
  readonly signal?: AbortSignal
}): Promise<{ readonly spilled: boolean; readonly value: unknown }>

export declare function withContextSpilling(
  call: (scope: unknown, tool: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
  options?: AgentMcpContextSpillOptions
): (scope: unknown, tool: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>

export declare function resultContent(value: unknown, isError?: boolean): AgentMcpResultContent

export declare function handleAgentMcpRequest(
  request: unknown,
  options: AgentMcpRequestOptions
): Promise<AgentMcpJsonRpcResponse | null>

export declare function createAgentTools(options: Record<string, unknown>): {
  call(scope: unknown, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<unknown>
}

export declare function createAgentMcpLifecycle(options: AgentMcpLifecycleOptions): AgentMcpLifecycle

export declare function requestFrames(
  onLine: (line: Uint8Array) => void,
  onOversized: () => void,
  limit?: number
): (chunk: Uint8Array) => void

export declare const oversizedRequest: { jsonrpc: '2.0'; id: null; error: { code: number; message: string } }

export declare function socketDirectory(directory?: string, create?: boolean): Promise<string>

export declare function startUnixSocket(
  serve: (socket: AgentMcpSocket) => void,
  options?: { directory?: string; launcher?: string; onFailure?: (error: Error) => void }
): Promise<() => Promise<void>>

export declare function startWindowsPipe(
  serve: (socket: AgentMcpSocket) => void,
  options?: {
    onFailure?: (error: Error) => void
    pipeFlag?: string
    config?: Partial<CorePathsConfig>
  }
): Promise<() => Promise<void>>

export declare function attachWindowsPipe(
  child: unknown,
  serve: (socket: AgentMcpSocket) => void,
  onFailure?: (error: Error) => void
): Promise<() => Promise<void>>

export declare function run(args?: string[], options?: Record<string, unknown>): Promise<void>
