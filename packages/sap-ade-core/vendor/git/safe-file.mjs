import { createHash, randomUUID } from 'node:crypto'
import { constants, realpath as fsRealpath } from 'node:fs'
import { lstat, open, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const canonicalPath = process.platform === 'win32' ? promisify(fsRealpath.native) : realpath
const deviceName = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i
const windows = process.platform === 'win32'

export function validRelativePath(path, maxLength = 1024) {
  if (typeof path !== 'string' || !path || path.length > maxLength || /[\\:\x00-\x1f]/.test(path)) return false
  return path.split('/').every((part) =>
    Boolean(part) && !/[. ]$/.test(part) && !deviceName.test(part) && part !== '.' && part !== '..')
}

async function resolveComponents(root, relative) {
  let parent = root
  const parts = relative.split('/')
  for (const [index, part] of parts.entries()) {
    const candidate = join(parent, part)
    const info = await lstat(candidate, { bigint: true })
    if (index === parts.length - 1 ? !info.isFile() : !info.isDirectory()) {
      throw new Error('Требуется обычный файл внутри worktree.')
    }
    const canonical = await canonicalPath(candidate)
    // Native realpath supplies the actual spelling. A case-only alias is acceptable only
    // if opening that spelling reached this inode, under this exact canonical parent.
    const actual = await lstat(canonical, { bigint: true })
    if (dirname(canonical) !== parent || info.dev !== actual.dev || info.ino !== actual.ino) {
      throw new Error('Путь файла выходит за пределы worktree.')
    }
    parent = canonical
  }
  return parent
}

// Read a bounded worktree-relative file through a no-follow descriptor and
// recheck its identity before and after the read. The caller must separately
// prove that the path belongs to the object's Git baseline.
export async function readRelativeFile(root, relative, { maxBytes = 1024 * 1024, signal } = {}) {
  if (!validRelativePath(relative)) throw new Error('Укажите относительный путь файла внутри worktree.')
  const canonicalRoot = await canonicalPath(root)
  const path = await resolveComponents(canonicalRoot, relative)
  const parentDir = dirname(path)
  let file
  let contents
  let parentInfo
  let beforeStat
  try {
    parentInfo = await lstat(parentDir, { bigint: true })
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const before = await file.stat({ bigint: true })
    beforeStat = before
    const unchanged = async () => {
      if (await resolveComponents(canonicalRoot, relative) !== path) return false
      const current = await lstat(path, { bigint: true })
      return current.isFile() && current.dev === before.dev && current.ino === before.ino
    }
    if (!before.isFile() || !await unchanged() || before.size > BigInt(maxBytes) ||
        process.platform === 'linux' && await realpath(`/proc/self/fd/${file.fd}`) !== path) {
      throw new Error('Файл слишком велик или его идентичность не подтверждена.')
    }
    contents = Buffer.alloc(Number(before.size) + 1)
    let offset = 0
    while (offset < contents.length) {
      signal?.throwIfAborted()
      const { bytesRead } = await file.read(contents, offset, contents.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const after = await file.stat({ bigint: true })
    if (offset !== Number(before.size) || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs ||
        !await unchanged()) {
      throw new Error('Файл изменился во время чтения. Повторите действие.')
    }
    contents = contents.subarray(0, offset)
  } finally {
    await file?.close()
  }
  return {
    path,
    bytes: contents,
    digest: createHash('sha256').update(contents).digest('hex'),
    identity: {
      canonicalRoot,
      parentDir,
      parentStat: { dev: parentInfo.dev, ino: parentInfo.ino },
      stat: {
        dev: beforeStat.dev, ino: beforeStat.ino, size: BigInt(contents.length),
        mtimeNs: beforeStat.mtimeNs, ctimeNs: beforeStat.ctimeNs, mode: beforeStat.mode
      }
    }
  }
}

function conflict() {
  return Object.assign(new Error('Файл изменился после проверки. Обновите содержимое и повторите действие.'), {
    code: 'FILE_CHANGED'
  })
}

function assertSameFile(now, expected) {
  return now.isFile() && now.dev === expected.dev && now.ino === expected.ino && now.size === expected.size &&
    now.mtimeNs === expected.mtimeNs && now.ctimeNs === expected.ctimeNs
}

// Atomically replace one worktree file after proving it is still the exact file
// that was read. The temp file lives in the same directory so rename is atomic.
export async function replaceRelativeFile(root, relative, bytes, expected, { signal } = {}) {
  if (!validRelativePath(relative)) throw new Error('Укажите относительный путь файла внутри worktree.')
  if (!Buffer.isBuffer(bytes) || bytes.length > 1024 * 1024) {
    throw new Error('Новое содержимое файла должно быть не больше 1 МиБ.')
  }
  const identity = expected?.identity
  if (!identity || !expected.path || typeof expected.digest !== 'string') {
    throw new Error('Сначала прочитайте файл перед заменой.')
  }
  const canonicalRoot = await canonicalPath(root)
  if (canonicalRoot !== identity.canonicalRoot) throw conflict()
  const targetPath = await resolveComponents(canonicalRoot, relative)
  if (targetPath !== expected.path || dirname(targetPath) !== identity.parentDir) throw conflict()
  const parentDir = identity.parentDir
  const checkParent = async () => {
    const parentNow = await lstat(parentDir, { bigint: true })
    if (!parentNow.isDirectory() || parentNow.dev !== identity.parentStat.dev ||
        parentNow.ino !== identity.parentStat.ino) throw conflict()
  }
  const checkTarget = async () => {
    if (await resolveComponents(canonicalRoot, relative) !== targetPath) throw conflict()
    const targetNow = await lstat(targetPath, { bigint: true })
    if (!assertSameFile(targetNow, identity.stat)) throw conflict()
    // Verify the actual bytes too: a same-size save within one timestamp tick would
    // otherwise pass the stat check and lose the newer content.
    let current
    try {
      current = await readRelativeFile(root, relative, { signal })
    } catch (error) {
      signal?.throwIfAborted()
      if (error?.name === 'AbortError') throw error
      throw conflict()
    }
    if (current.digest !== expected.digest) throw conflict()
  }
  await checkParent()
  await checkTarget()
  signal?.throwIfAborted()
  const tmpPath = join(parentDir, `.sap-format-${randomUUID()}.tmp`)
  const mode = Number(identity.stat.mode & 0o777n) || 0o644
  let handle
  let opened
  let renamed = false
  try {
    handle = await open(tmpPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode)
    opened = await handle.stat({ bigint: true })
    if (!opened.isFile()) throw new Error('Не удалось создать временный файл формата.')
    await checkParent()
    if (dirname(await canonicalPath(tmpPath)) !== parentDir) throw conflict()
    if (process.platform === 'linux' && await realpath(`/proc/self/fd/${handle.fd}`) !== tmpPath) throw conflict()
    let offset = 0
    while (offset < bytes.length) {
      signal?.throwIfAborted()
      const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset)
      if (!bytesWritten) throw new Error('Не удалось записать временный файл формата.')
      offset += bytesWritten
    }
    if (!windows) await handle.chmod(mode)
    await handle.sync()
    await handle.close()
    handle = undefined
    // Verify the parent first, then the target digest as the last asynchronous check
    // before rename, so no awaited operation sits between the digest and the rename.
    await checkParent()
    await checkTarget()
    signal?.throwIfAborted()
    const backoff = [25, 75, 150]
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmpPath, targetPath)
        break
      } catch (error) {
        if (!windows || attempt >= backoff.length || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
        await new Promise((resolve) => setTimeout(resolve, backoff[attempt]))
        signal?.throwIfAborted()
        await checkParent()
        await checkTarget()
      }
    }
    renamed = true
    await checkParent()
    const written = await lstat(targetPath, { bigint: true })
    if (!written.isFile() || dirname(await canonicalPath(targetPath)) !== parentDir ||
        !windows && (written.dev !== opened.dev || written.ino !== opened.ino)) throw conflict()
  } finally {
    await handle?.close().catch(() => {})
    if (!renamed) await rm(tmpPath, { force: true }).catch(() => {})
  }
}
