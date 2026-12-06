import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { Duplex } from 'node:stream'
import { DEFAULT_CORE_CONFIG } from '../../config.mjs'
import { resolveBundledAdapterPaths } from '../../sap/sap.mjs'

// The native helper owns the listening pipe. Only its inherited stdio carries
// connection events and MCP messages between it and the worker.
export async function attachWindowsPipe(child, serve, onFailure) {
  const clients = new Map()
  const lines = createInterface({ input: child.stdout })
  const closed = new Promise((resolve) => child.once('close', resolve))
  const { promise: started, resolve: ready, reject: startupError } = Promise.withResolvers()
  let running = false
  let stopping = false
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr = (stderr + chunk).slice(-1000) })

  function shutdown() {
    stopping = true
    for (const client of clients.values()) client.destroy()
    clients.clear()
    child.kill()
  }

  function fail(error) {
    if (stopping) return
    shutdown()
    if (running) onFailure(error)
    else startupError(error)
  }

  child.on('error', fail)
  child.stdin.on('error', fail)
  child.stdout.on('error', fail)
  lines.on('error', fail)
  closed.then(() => fail(new Error(stderr.trim() || 'The Windows MCP pipe helper exited.')))

  lines.on('line', (line) => {
    if (stopping) return
    try {
      const { kind, id, data } = JSON.parse(line)
      if (kind === 'ready') {
        running = true
        ready()
        return
      }
      if (kind === 'open') {
        const client = new Duplex({
          read() {},
          write(chunk, _encoding, done) {
            if (stopping) return done()
            child.stdin.write(`${JSON.stringify({ id, data: chunk.toString() })}\n`, done)
          },
          destroy(error, done) {
            if (clients.delete(id) && !stopping) child.stdin.write(`${JSON.stringify({ id })}\n`)
            done(error)
          }
        })
        clients.set(id, client)
        serve(client)
        return
      }
      const client = clients.get(id)
      if (kind === 'line' && client && !client.push(`${data ?? ''}\n`)) client.destroy()
      if (kind === 'close') {
        clients.delete(id)
        client?.destroy()
      }
    } catch (error) {
      fail(error)
    }
  })

  const timer = setTimeout(() => fail(new Error('The Windows MCP pipe helper did not start.')), 10_000)
  try {
    await started
  } catch (error) {
    await closed
    throw error
  } finally {
    clearTimeout(timer)
  }
  return async () => {
    if (!stopping) shutdown()
    await closed
  }
}

export function startWindowsPipe(serve, {
  onFailure,
  pipeFlag = DEFAULT_CORE_CONFIG.mcpWindowsPipeFlag,
  config = DEFAULT_CORE_CONFIG
} = {}) {
  if (!['x64', 'arm64'].includes(process.arch)) throw new Error('Windows SAP ADE MCP requires x64 or ARM64.')
  const candidates = resolveBundledAdapterPaths(`win32-${process.arch}`, 'sap-headless-mcp.exe', config)
  const executable = candidates.find((candidate) => existsSync(candidate))
  if (!executable) throw new Error('The Windows SAP ADE MCP helper is not installed.')
  const child = spawn(executable, [pipeFlag], {
    cwd: dirname(executable), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { SystemRoot: process.env.SystemRoot }
  })
  return attachWindowsPipe(child, serve, onFailure)
}
