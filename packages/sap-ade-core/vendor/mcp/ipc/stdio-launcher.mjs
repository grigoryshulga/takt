#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdir, readdir, realpath, unlink } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { dirname, isAbsolute, join } from 'node:path'
import { Transform } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CORE_CONFIG } from '../../config.mjs'

/**
 * Standalone agent MCP launcher for `@sap-ade/core`. A host that has to embed a
 * launcher in a single launch argument keeps its own copy (Orca keeps
 * `mcp/stdio.mjs`); this module may import the package configuration because it
 * is always executed from the installed package.
 */

const defaultPipePrefix = 'sap-ade-mcp-v1-'

const disabled = 'Enable the SAP ADE MCP setting in the running host application.'

export const oversizedRequest = { jsonrpc: '2.0', id: null,
  error: { code: -32600, message: 'Request exceeds 128 KiB' } }

export function requestFrames(onLine, onOversized, limit = 128 * 1024) {
  let frame
  let length = 0
  let discarding = false
  return (chunk) => {
    for (let offset = 0; offset < chunk.length;) {
      const newline = chunk.indexOf(10, offset)
      const end = newline < 0 ? chunk.length : newline
      const size = end - offset
      if (!discarding && length + size > limit) {
        onOversized()
        discarding = true
      }
      if (!discarding) {
        if (newline >= 0 && !length) onLine(chunk.subarray(offset, end))
        else {
          frame ??= Buffer.allocUnsafe(limit)
          chunk.copy(frame, length, offset, end)
          length += size
          if (newline >= 0) onLine(frame.subarray(0, length))
        }
      }
      if (newline >= 0) {
        discarding = false
        length = 0
      }
      offset = end + 1
    }
  }
}

// Keep the same ownership check on both sides of the Unix socket. The runtime
// directory name is host-specific, so the caller passes the host's own prefix.
export async function socketDirectory(directory, create = false, dirPrefix = DEFAULT_CORE_CONFIG.mcpUnixDirPrefix) {
  const uid = process.getuid()
  directory ??= process.env.SAP_ADE_MCP_DIR || `/tmp/${dirPrefix}-${uid}`
  if (create) await mkdir(directory, { mode: 0o700 }).catch((error) => {
    if (error.code !== 'EEXIST') throw error
  })
  const info = await lstat(directory).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    throw new Error(disabled)
  })
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o777) !== 0o700) {
    throw new Error('SAP ADE MCP requires a private runtime directory owned by this user.')
  }
  return directory
}

export async function probeUnixSockets(directory, { keep = false } = {}) {
  const sockets = []
  for (const name of await readdir(directory)) {
    if (!/^mcp-[a-f0-9]{12}\.sock$/.test(name)) continue
    const path = join(directory, name)
    const original = await lstat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!original?.isSocket() || original.uid !== process.getuid()) continue
    const socket = createConnection(path)
    const closed = new Promise((resolve) => socket.once('close', (hadError) => resolve(hadError ? 1 : 0)))
    socket.on('error', () => {})
    try {
      await once(socket, 'connect', { signal: AbortSignal.timeout(1000) })
      if (keep) sockets.push({ socket, closed })
      else socket.destroy()
    } catch (error) {
      socket.destroy()
      if (error.code === 'ECONNREFUSED') {
        const current = await lstat(path).catch(() => null)
        if (current?.isSocket() && current.dev === original.dev && current.ino === original.ino) {
          await unlink(path).catch(() => {})
        }
      }
      if (error.code !== 'ENOENT' && error.code !== 'ECONNREFUSED') {
        sockets.forEach(({ socket }) => socket.destroy())
        if (error.name === 'AbortError') throw new Error('Could not determine which host instances are listening for SAP ADE MCP.')
        throw error
      }
    }
  }
  return sockets
}

async function connectUnix(directory, dirPrefix) {
  const sockets = await probeUnixSockets(await socketDirectory(directory, false, dirPrefix), { keep: true })
  if (sockets.length !== 1) {
    sockets.forEach(({ socket }) => socket.destroy())
    throw new Error(sockets.length ? 'Multiple host instances are running SAP ADE MCP.' : disabled)
  }
  const [{ socket, closed }] = sockets
  socket.on('error', (error) => process.stderr.write(`SAP ADE MCP connection failed: ${error.message}\n`))
  return { input: socket, output: socket, closed }
}

function connectWindows(pipePrefix) {
  const root = process.env.SystemRoot
  if (!/^[A-Za-z]:[\\/]/.test(root ?? '')) throw new Error('Cannot locate Windows PowerShell.')
  const exe = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
$ErrorActionPreference = 'Stop'
try {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $sid = $identity.User.Value
  $identity.Dispose()
  $rights = [IO.Pipes.PipeAccessRights]'ReadData, WriteData, ReadPermissions, Synchronize'
  $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', ('${pipePrefix}' + $sid), $rights, 'Asynchronous', 'Identification', 'None')
  try { $pipe.Connect(3000) } catch { throw '${disabled}' }
  if ($pipe.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid) {
    throw 'The Windows MCP pipe belongs to another account.'
  }
  $fromPipe = $pipe.CopyToAsync([Console]::OpenStandardOutput())
  $toPipe = [Console]::OpenStandardInput().CopyToAsync($pipe)
  $tasks = [Threading.Tasks.Task[]]@($fromPipe, $toPipe)
  $finished = [Threading.Tasks.Task]::WaitAny($tasks)
  [void] $tasks[$finished].GetAwaiter().GetResult()
} catch {
  [Console]::Error.WriteLine('SAP ADE MCP: ' + $_.Exception.Message)
  exit 1
} finally {
  if ($null -ne $pipe) { $pipe.Dispose() }
}
`
  // The helper sends no worktree or MCP bytes until it has checked the pipe's owner.
  const child = spawn(exe, ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], {
    cwd: dirname(exe), windowsHide: true, stdio: ['pipe', 'pipe', 'inherit']
  })
  const closed = once(child, 'close').then(([code]) => code ?? 1)
  return { input: child.stdin, output: child.stdout, closed }
}

function parse(args) {
  const parsed = {}
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]
    const value = args[index + 1]
    if (!['--worktree', '--socket-dir', '--pipe-prefix'].includes(flag) || typeof value !== 'string') {
      throw new Error('Usage: node stdio-launcher.mjs [--worktree <absolute root>] [--socket-dir <path>] [--pipe-prefix <prefix>]')
    }
    parsed[flag.slice(2)] = value
  }
  if (parsed.worktree !== undefined && !isAbsolute(parsed.worktree)) throw new Error('--worktree must be absolute.')
  if (parsed['socket-dir'] !== undefined && !isAbsolute(parsed['socket-dir'])) throw new Error('--socket-dir must be absolute.')
  if (parsed['pipe-prefix'] !== undefined && !/^[a-z0-9-]+$/i.test(parsed['pipe-prefix'])) throw new Error('--pipe-prefix must be a name.')
  return parsed
}

export async function run(args = process.argv.slice(2), options = {}) {
  try {
    const parsed = parse(args)
    const worktree = await realpath(parsed.worktree ?? process.cwd())
    const dirPrefix = options.dirPrefix ?? DEFAULT_CORE_CONFIG.mcpUnixDirPrefix
    // The runtime directory honours --socket-dir and SAP_ADE_MCP_DIR too.
    const directory = options.directory ?? parsed['socket-dir']
    const pipePrefix = options.pipePrefix ?? parsed['pipe-prefix'] ?? process.env.SAP_ADE_MCP_PIPE_PREFIX ??
      defaultPipePrefix
    const { input, output, closed } = process.platform === 'win32'
      ? connectWindows(pipePrefix)
      : await connectUnix(directory, dirPrefix)
    input.on('error', () => {})
    output.pipe(process.stdout, { end: false })
    input.write(`${JSON.stringify({ worktree })}\n`)
    // The native pipe helper drops oversized lines before the worker sees them.
    let source = process.stdin
    if (process.platform === 'win32') {
      const feed = requestFrames((line) => source.push(`${line.toString('utf8')}\n`),
        () => process.stdout.write(`${JSON.stringify(oversizedRequest)}\n`))
      source = new Transform({ transform(chunk, _encoding, done) { feed(chunk); done() } })
      process.stdin.pipe(source)
    }
    source.pipe(input)
    try {
      process.exitCode = await closed
    } finally {
      source.unpipe(input)
      if (source !== process.stdin) process.stdin.unpipe(source)
      process.stdin.pause()
      process.stdin.unref?.()
    }
  } catch (error) {
    process.stderr.write(`SAP ADE MCP: ${error.message}\n`)
    process.exitCode = 1
  }
}

if (import.meta.url.startsWith('file:') && process.argv[1] &&
    await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url)) {
  await run()
}
