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

export interface AgentMcpRequestOptions {
  readonly scope?: unknown
  readonly call: (scope: unknown, tool: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
  readonly timeoutMs?: (scope?: unknown) => Promise<number>
  readonly signal?: AbortSignal
  readonly serverName?: string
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

export declare const agentToolDefinitions: readonly AgentMcpToolDefinition[]

export declare function listAgentTools(): AgentMcpToolDefinition[]

export declare function agentToolMatches(name: string, args: unknown): boolean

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
