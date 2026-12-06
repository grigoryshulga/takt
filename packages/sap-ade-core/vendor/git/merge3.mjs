import { constants } from 'node:fs'
import { mkdtemp, open, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { lineArray } from '../abap/abap-class-methods.mjs'
import { baselinesByPath, openLocalGit, sha, validPath } from './local-git.mjs'
import { runGit } from './git-command.mjs'
import { readRelativeFile } from './safe-file.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

const maxBytes = 1_000_000
const gitOperations = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer']
const etagPattern = /^"[a-f0-9]{64}"$/i
const classPartSource = /^([a-z0-9_#]+)\.clas\.(locals_def|locals_imp|macros|testclasses)\.abap$/i
const classMainSource = /^([a-z0-9_#]+)\.clas\.abap$/i
const interfaceSource = /^([a-z0-9_#]+)\.intf\.abap$/i
const programSource = /^([a-z0-9_#]+)\.prog\.abap$/i
const functionSource = /^[a-z0-9_#]+\.fugr\.([a-z0-9_#]+)\.abap$/i
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export const mergeMessages = {
  merged: 'Изменения SAP объединены без конфликтов',
  unchanged: 'Слияние не изменило файл',
  conflicts: (count) => `Объединено с конфликтами (${count}) — проверьте маркеры в файле`
}

const decodeName = (value) => value.replaceAll('#', '/').toUpperCase()

function decodeText(bytes) {
  try {
    return decoder.decode(bytes)
  } catch {
    throw new Error('Файл не является текстом UTF-8. Слияние с SAP недоступно.')
  }
}

const normalize = (value) => value.replace(/\r\n?/g, '\n')

function safeEtag(value, hasCredentialText) {
  if (typeof value !== 'string' || !etagPattern.test(value)) return null
  return hasCredentialText?.(value) ? null : value
}

// Resolve the supported SAP object and class-part file for a worktree path.
// The Git baseline key is authoritative for REPORT/INCLUDE and class parts.
export function mergeTarget(path, key) {
  const file = basename(path)
  const part = classPartSource.exec(file)
  if (part) {
    const name = decodeName(part[1])
    return key === `CLASS:${name}` ? { type: 'CLASS', name, part: part[2] } : null
  }
  const fn = functionSource.exec(file)
  if (fn) {
    const name = decodeName(fn[1])
    return key === `FUNCTION:${name}` ? { type: 'FUNCTION', name } : null
  }
  const main = classMainSource.exec(file)
  if (main) {
    const name = decodeName(main[1])
    return key === `CLASS:${name}` ? { type: 'CLASS', name } : null
  }
  const intf = interfaceSource.exec(file)
  if (intf) {
    const name = decodeName(intf[1])
    return key === `INTERFACE:${name}` ? { type: 'INTERFACE', name } : null
  }
  const program = programSource.exec(file)
  if (program) {
    const name = decodeName(program[1])
    if (key === `INCLUDE:${name}`) return { type: 'INCLUDE', name }
    if (key === `REPORT:${name}`) return { type: 'REPORT', name }
    return null
  }
  return null
}

async function exists(path) {
  return stat(path).then(() => true, (error) => {
    if (error.code === 'ENOENT') return false
    throw error
  })
}

async function assertIdle(repo, signal) {
  const { stdout } = await repo.git(['rev-parse', '--absolute-git-dir'])
  const gitDir = await realpath(stdout.trim())
  for (const name of gitOperations) {
    if (await exists(join(gitDir, name))) {
      throw new Error('Завершите или отмените текущую Git-операцию перед слиянием с SAP.')
    }
  }
  const unmerged = await repo.git(['ls-files', '--unmerged', '-z'])
  if (unmerged.stdout) throw new Error('Разрешите конфликты Git перед слиянием с SAP.')
  signal?.throwIfAborted()
}

async function assertVerifiedHead(repo, baselineSha, signal) {
  const { stdout } = await repo.git(['rev-parse', '--verify', 'HEAD'])
  const head = stdout.trim()
  if (head && head === repo.head) return
  try {
    await repo.git(['merge-base', '--is-ancestor', baselineSha, head])
  } catch {
    signal?.throwIfAborted()
    throw new Error('Ветка Git изменилась во время слияния. Повторите действие.')
  }
}

async function readSapPart(context, target, signal, readSap, hasCredentialText) {
  let result
  try {
    result = await readSap(context, 'sap_read_class_part', { name: target.name, part: target.part }, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.sapCode === 'HTTP_404' || error?.sapObjectAbsent === true) return { lines: [], etag: null }
    throw error
  }
  if (result?.name !== target.name || result?.type !== 'CLASS' || result?.part !== target.part) {
    throw new Error('SAP вернул другую часть класса для слияния.')
  }
  if (result.readback === 'NO_CODE') {
    if (result.etag !== null) throw new Error('SAP вернул неоднозначную пустую часть класса.')
    return { lines: [], etag: null }
  }
  if (!lineArray(result.lines)) throw new Error('SAP не подтвердил часть класса для слияния.')
  return { lines: result.lines, etag: safeEtag(result.etag, hasCredentialText) }
}

async function readSapSide(context, target, signal, readSap, hasCredentialText) {
  if (typeof readSap !== 'function') throw new Error('Чтение исходника SAP недоступно.')
  if (target.part) return readSapPart(context, target, signal, readSap, hasCredentialText)
  const args = target.type === 'FUNCTION' ? { type: target.type, name: target.name, state: 'LATEST' } :
    { type: target.type, name: target.name }
  const result = await readSap(context, 'sap_read_source', args, signal)
  if (result?.name != null && result.name !== target.name || result?.type != null && result.type !== target.type) {
    throw new Error('SAP вернул другой исходник для слияния.')
  }
  if (!lineArray(result?.lines)) throw new Error('SAP не подтвердил исходник для слияния.')
  return { lines: result.lines, etag: safeEtag(result.etag, hasCredentialText) }
}

async function runMerge(temp, label, signal) {
  const options = { cwd: temp, signal, encoding: 'buffer', maxBuffer: maxBytes * 8 }
  try {
    const { stdout } = await runGit(['merge-file', '-p', '-L', 'Локальная версия', '-L', 'Git-база', '-L', label,
      'ours', 'base', 'theirs'], options)
    return { merged: stdout, conflicts: 0 }
  } catch (error) {
    signal?.throwIfAborted()
    const stdout = Buffer.isBuffer(error.stdout) ? error.stdout :
      typeof error.stdout === 'string' ? Buffer.from(error.stdout, 'utf8') : null
    if (!Number.isInteger(error.code) || error.code < 1 || error.code >= 128 || stdout === null) {
      throw new Error('Git не выполнил трёхстороннее слияние файла.')
    }
    return { merged: stdout, conflicts: error.code }
  }
}

// Write merged bytes to the canonical file only while the on-disk digest still
// matches the digest observed before the merge. The caller's beforeRename hook
// rechecks Git state, binding and focus at the replacement boundary.
export async function writeMergedFile(root, relative, expectedDigest, bytes, signal, beforeRename) {
  const current = await readRelativeFile(root, relative, { maxBytes, signal })
  if (current.digest !== expectedDigest) throw new Error('Файл изменился во время слияния. Повторите действие.')
  const target = current.path
  const mode = (await stat(target)).mode & 0o777
  const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.merge.tmp`)
  let file
  try {
    file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode)
    await file.writeFile(bytes)
    await file.sync()
    await file.close()
    file = undefined
    const again = await readRelativeFile(root, relative, { maxBytes, signal }).catch(() => null)
    if (!again || again.digest !== expectedDigest) throw new Error('Файл изменился во время слияния. Повторите действие.')
    await beforeRename?.()
    signal?.throwIfAborted()
    const final = await readRelativeFile(root, relative, { maxBytes, signal }).catch(() => null)
    if (!final || final.digest !== expectedDigest) throw new Error('Файл изменился во время слияния. Повторите действие.')
    await rename(temp, target)
  } catch (error) {
    await file?.close().catch(() => {})
    await unlink(temp).catch(() => {})
    throw error
  }
}

// Merge the current worktree file with the live SAP source through git merge-file.
// The three inputs are validated as UTF-8, normalized to LF for comparison and
// restored to the local line-ending convention before the atomic replacement.
export async function mergeWithSap(context, { path }, signal, hooks = {}) {
  const { readSap, verifyFocus, hasCredentialText } = hooks
  if (!validPath(path)) throw new Error('Выберите файл в worktree.')
  if (!context?.workspace?.path) throw new Error('Откройте локальное Git-worktree.')
  const saved = context.saved ?? {}
  if (!saved.profile || context.saved.detached) throw new Error('Проверьте профиль SAP этого worktree.')
  const link = baselinesByPath(saved.baselines).get(path)
  if (!link || !sha.test(link.sha)) {
    throw new Error('У выбранного файла нет Git-базы SAP. Слияние с SAP недоступно.')
  }
  const target = mergeTarget(path, link.key)
  if (!target) throw new Error('Этот файл не относится к поддерживаемому исходнику SAP.')
  const repo = await openLocalGit(context.workspace.path, signal, { isolated: true })
  await assertIdle(repo, signal)
  await repo.assertBase({ sha: link.sha, paths: [path] })
  const base = await repo.blob(link.sha, path).catch((error) => {
    signal?.throwIfAborted()
    throw error
  })
  if (base === null) throw new Error('В Git-базе нет содержимого этого файла. Слияние с SAP недоступно.')
  const ours = await readRelativeFile(repo.root, path, { maxBytes, signal }).catch((error) => {
    signal?.throwIfAborted()
    if (error.code === 'ENOENT') throw new Error('Локальный файл не найден. Восстановите его перед слиянием.')
    throw error
  })
  const oursText = decodeText(ours.bytes)
  const eol = oursText.includes('\r\n') ? '\r\n' : '\n'
  const trailing = oursText.endsWith('\n')
  const baseText = normalize(decodeText(base))
  const localText = normalize(oursText)
  const sap = await readSapSide(context, target, signal, readSap, hasCredentialText)
  const theirsText = sap.lines.length ? `${sap.lines.join('\n')}${trailing ? '\n' : ''}` : ''
  const label = `SAP (${saved.profile.system}/${saved.profile.client})`
  const temp = await mkdtemp(join(tmpdir(), hooks?.config?.tempPrefixes?.merge3 ?? DEFAULT_CORE_CONFIG.tempPrefixes.merge3))
  let merged
  let conflicts
  try {
    await Promise.all([
      writeFile(join(temp, 'base'), baseText),
      writeFile(join(temp, 'ours'), localText),
      writeFile(join(temp, 'theirs'), theirsText)
    ])
    const outcome = await runMerge(temp, label, signal)
    merged = normalize(decodeText(outcome.merged))
    conflicts = outcome.conflicts
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
  signal?.throwIfAborted()
  if (merged === localText) {
    return { status: 'unchanged', path, conflicts: 0, sapEtag: sap.etag, message: mergeMessages.unchanged }
  }
  const mergedBytes = Buffer.from(eol === '\n' ? merged : merged.replaceAll('\n', eol), 'utf8')
  await writeMergedFile(repo.root, path, ours.digest, mergedBytes, signal, async () => {
    signal?.throwIfAborted()
    await assertIdle(repo, signal)
    await assertVerifiedHead(repo, link.sha, signal)
    await verifyFocus?.(signal)
    signal?.throwIfAborted()
  })
  return {
    status: conflicts ? 'conflicts' : 'merged',
    path,
    conflicts,
    sapEtag: sap.etag,
    message: conflicts ? mergeMessages.conflicts(conflicts) : mergeMessages.merged
  }
}
