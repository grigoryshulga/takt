import { runGit } from './git-command.mjs'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

async function requireSameDirectory(root, before) {
  const current = await lstat(root, { bigint: true })
  if (!current.isDirectory() || current.dev !== before.dev || current.ino !== before.ino) {
    throw new Error('Каталог снимков SAP изменился во время записи. Повторите действие.')
  }
  return current
}

export async function snapshotDirectory(root, name, markerText, signal) {
  const realRoot = await realpath(root)
  const directory = join(realRoot, name)
  const git = (args) => runGit(args, { cwd: realRoot, signal })
  if ((await git(['ls-files', '--', name])).stdout) throw new Error('Git уже отслеживает служебный каталог снимков SAP.')
  const created = await mkdir(directory, { mode: 0o700 }).then(() => true, (error) => {
    if (error.code !== 'EEXIST') throw error
    return false
  })
  if (!(await lstat(directory)).isDirectory()) throw new Error('Каталог снимков SAP должен быть локальным и без символьных ссылок.')
  const ignore = join(directory, '.gitignore')
  if (created) await writeFile(ignore, markerText, { flag: 'wx', mode: 0o600 })
  const marker = await lstat(ignore).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!marker?.isFile() || await readFile(ignore, 'utf8') !== markerText) {
    throw new Error('Служебный каталог снимков SAP занят другими файлами.')
  }
  async function requireIgnored(path) {
    await git(['check-ignore', '-q', '--', path]).catch((error) => {
      if (error.code === 1) throw new Error('Git не игнорирует снимок SAP.')
      throw error
    })
  }
  return { directory, requireIgnored }
}

// A snapshot replacement is anchored to the verified directory on every
// platform: exclusive O_NOFOLLOW temporary file, identity and canonical-path
// checks before and after the bytes are written, then an atomic rename.
export async function writeSnapshotFile(directory, filename, text, signal, expected) {
  const root = await realpath(directory)
  const before = await lstat(root, { bigint: true })
  if (!before.isDirectory() || (expected && (expected.dev !== before.dev || expected.ino !== before.ino))) {
    throw new Error('Каталог снимков SAP изменился. Повторите действие.')
  }
  const next = join(root, `.${randomUUID()}.tmp`)
  const target = join(root, filename)
  let handle
  try {
    handle = await open(next, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      (constants.O_NOFOLLOW ?? 0), 0o600)
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile()) throw new Error('Снимок SAP должен быть обычным файлом.')
    await requireSameDirectory(root, before)
    if (dirname(await realpath(next)) !== root) throw new Error('Снимок SAP выходит за пределы каталога.')
    signal?.throwIfAborted()
    await handle.writeFile(text)
    await handle.sync()
    await requireSameDirectory(root, before)
    await handle.close()
    handle = undefined
    await rename(next, target)
    await requireSameDirectory(root, before)
    const written = await lstat(target, { bigint: true })
    if (!written.isFile() || dirname(await realpath(target)) !== root) {
      throw new Error('Снимок SAP изменился во время записи.')
    }
  } finally {
    await handle?.close()
    await rm(next, { force: true })
  }
}
