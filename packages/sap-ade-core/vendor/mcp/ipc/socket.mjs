import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { rename, symlink, unlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { probeUnixSockets, socketDirectory } from './stdio-launcher.mjs'
import { DEFAULT_CORE_CONFIG } from '../../config.mjs'

const defaultLauncher = () => fileURLToPath(new URL('./stdio-launcher.mjs', import.meta.url))

export async function startUnixSocket(serve, {
  directory,
  dirPrefix = DEFAULT_CORE_CONFIG.mcpUnixDirPrefix,
  launcher,
  onFailure = () => {}
} = {}) {
  const runtime = await socketDirectory(directory, true, dirPrefix)
  await probeUnixSockets(runtime)
  const name = `mcp-${randomBytes(6).toString('hex')}`
  const server = createServer()
  const clients = new Set()
  server.on('connection', (socket) => {
    if (clients.size >= 32) return socket.destroy()
    clients.add(socket)
    socket.on('close', () => clients.delete(socket))
    serve(socket)
  })
  const privatePath = join(runtime, `${name}.bind`)
  const publishedPath = join(runtime, `${name}.sock`)
  server.listen(privatePath)
  await once(server, 'listening')
  let stopping = false
  const stop = async () => {
    stopping = true
    for (const client of clients) client.destroy()
    await unlink(publishedPath).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    }).finally(() => new Promise((resolve) => server.close(resolve)))
  }

  server.on('error', (error) => { if (!stopping) onFailure(error) })
  server.once('close', () => { if (!stopping) onFailure(new Error('The Unix MCP listener closed unexpectedly.')) })

  // Older agent sessions still resolve their launcher through this symlink.
  const launcherLink = join(runtime, `${name}.mjs`)
  try {
    // Discovery sees a unique pathname only after the socket is accepting connections.
    await rename(privatePath, publishedPath)
    await symlink(launcher ?? defaultLauncher(), launcherLink)
    await rename(launcherLink, join(runtime, 'stdio.mjs'))
  } catch (error) {
    await unlink(launcherLink).catch(() => {})
    await stop()
    throw error
  }
  return stop
}
