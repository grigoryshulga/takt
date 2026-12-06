import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { writeSnapshotFile } from '../git/snapshots.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Keep the verified source in this worktree's Git metadata, outside its index and rollback paths.
export function publicationSnapshots(repo, signal, config = DEFAULT_CORE_CONFIG) {
  let location
  async function gitDirectory() {
    return location ??= repo.git(['rev-parse', '--absolute-git-dir'])
      .then(({ stdout }) => realpath(stdout.trim()))
  }

  async function directory() {
    return join(await gitDirectory(), config.publicationGitSubdir)
  }

  async function readFolder(folder, hash) {
    const folderStatus = await lstat(folder).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!folderStatus?.isDirectory()) return undefined
    try {
      const file = join(folder, hash)
      const stat = await lstat(file)
      if (!stat.isFile() || stat.size > 12 * 1024 * 1024) return null
      const snapshot = JSON.parse(await readFile(file, { encoding: 'utf8', signal }))
      return digest(snapshot) === hash ? snapshot : null
    } catch (error) {
      signal?.throwIfAborted()
      if (error.code === 'ENOENT') return undefined
      if (error instanceof SyntaxError) return null
      throw error
    }
  }

  async function read(hash) {
    if (!/^[a-f0-9]{64}$/.test(hash ?? '')) return null
    const primary = await readFolder(await directory(), hash)
    if (primary !== undefined) return primary
    // Checkpoints confirmed before a host migration stay readable.
    const gitRoot = await gitDirectory()
    for (const subdir of config.legacyPublicationGitSubdirs ?? []) {
      const legacy = await readFolder(join(gitRoot, subdir), hash)
      if (legacy !== undefined) return legacy
    }
    return null
  }

  async function save(snapshot) {
    const folder = await directory()
    await mkdir(folder, { mode: 0o700, recursive: true })
    if (!(await lstat(folder)).isDirectory()) throw new Error('Каталог версий SAP должен быть обычным каталогом.')
    await writeSnapshotFile(folder, digest(snapshot), JSON.stringify(snapshot), signal)
  }

  return { read, save }
}
