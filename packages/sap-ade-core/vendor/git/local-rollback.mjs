import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readlink, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { digest, isConflict, openLocalGit, worktreeStatus } from './local-changes.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

const operations = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer']
// Both neutral and Orca snapshot directories stay on disk: they are service
// state, never developer files to roll back.
const excludedDirs = (config) =>
  new Set((config?.rollbackExcludedDirs ?? DEFAULT_CORE_CONFIG.rollbackExcludedDirs).map((dir) => dir.toLowerCase()))
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export const staleRollback = 'Состояние worktree изменилось. Откройте новый предпросмотр отката.'

async function stat(path) {
  return lstat(path, { bigint: true }).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

async function requireIdle(gitDir) {
  if ((await Promise.all(operations.map((name) => stat(join(gitDir, name))))).some(Boolean)) {
    throw new Error('Завершите или отмените текущую Git-операцию, затем откройте предпросмотр отката.')
  }
  if (await stat(join(gitDir, 'index.lock'))) throw new Error('Индекс Git занят. Повторите предпросмотр после завершения записи.')
}

function parseEntries(buffer) {
  return new Map(decoder.decode(buffer).split('\0').filter(Boolean).map((row) => {
    const tab = row.indexOf('\t')
    return [row.slice(tab + 1), row.slice(0, tab)]
  }))
}

async function diskState(root, path, signal) {
  const parts = path.split('/')
  let absolute = root
  for (const part of parts.slice(0, -1)) {
    absolute = join(absolute, part)
    const info = await stat(absolute)
    if (!info) return null
    if (!info.isDirectory() || await stat(join(absolute, '.git'))) {
      throw new Error(`Путь заблокирован символьной ссылкой, файлом или вложенным репозиторием: ${path}`)
    }
  }
  absolute = join(absolute, parts.at(-1))
  const before = await stat(absolute)
  if (!before) return null
  const hash = createHash('sha256')
  if (before.isSymbolicLink()) hash.update(await readlink(absolute, { encoding: 'buffer' }))
  else if (before.isFile() && before.nlink === 1n) {
    for await (const chunk of createReadStream(absolute, { signal })) hash.update(chunk)
  } else {
    throw new Error(`Для отката требуется обычный файл или символьная ссылка: ${path}`)
  }
  const after = await stat(absolute)
  if (!after || ['ino', 'dev', 'mode', 'size', 'mtimeNs', 'ctimeNs'].some((key) => before[key] !== after[key])) {
    throw new Error(staleRollback)
  }
  return `${after.mode}:${hash.digest('hex')}`
}

export async function planLocalRollback(context, signal, config = DEFAULT_CORE_CONFIG) {
  const excludedSnapshots = excludedDirs(config)
  const repo = await openLocalGit(context.workspace.path, signal, { isolated: true })
  if (!repo.head) throw new Error('Для отката требуется Git-коммит HEAD.')
  const gitPath = async (flag) => (await repo.git(['rev-parse', flag])).stdout.replace(/\r?\n$/, '')
  if (await realpath(await gitPath('--show-toplevel')) !== repo.root) throw new Error('Откройте корень локального Git-worktree.')
  const gitDir = await realpath(await gitPath('--absolute-git-dir'))
  await requireIdle(gitDir)
  const statuses = await worktreeStatus(repo, ['--ignore-submodules=none'])
  if ([...statuses.values()].some(isConflict)) throw new Error('Разрешите конфликты Git перед откатом локальных изменений.')
  const paths = [...statuses.keys()].filter((path) => !excludedSnapshots.has(path.split('/')[0].toLowerCase())).sort()
  if (paths.some((path) => isAbsolute(path) || path.includes('\\') || path.split('/').some((part) =>
    !part || part === '..' || part === '.' || part.toLowerCase() === '.git'))) {
    throw new Error('В списке Git есть неподдерживаемый путь или вложенный репозиторий.')
  }
  const files = []
  if (paths.length) {
    // check-ignore parses pathspec magic, but rejects the literal pathspec flag.
    const input = `${paths.map((path) => `./${path}`).join('\0')}\0`
    const [tree, staged, ignored] = await Promise.all([
      repo.git(['ls-tree', '-rz', '--full-tree', repo.head], 'buffer'),
      repo.git(['ls-files', '--stage', '-z'], 'buffer'),
      repo.git(['check-ignore', '-z', '--stdin'], 'buffer', { input }).catch((error) => {
        if (error.code !== 1) throw error
        return error
      })
    ])
    const head = parseEntries(tree.stdout)
    const index = parseEntries(staged.stdout)
    const excluded = new Set(decoder.decode(ignored.stdout).split('\0').map((path) => path.slice(2)))
    for (const path of paths) {
      const committed = head.get(path)
      const entry = index.get(path)
      if (committed?.startsWith('160000 ') || entry?.startsWith('160000 ')) {
        throw new Error(`Откат подмодуля требует отдельной операции Git: ${path}`)
      }
      const disk = await diskState(repo.root, path, signal)
      if (disk && excluded.has(path)) throw new Error(`Откат затронул бы игнорируемый файл: ${path}`)
      if (!committed && !entry && !disk) throw new Error(staleRollback)
      files.push({ path, action: committed ? 'restore' : 'remove', entry, disk, flags: statuses.get(path) })
    }
  }
  await requireIdle(gitDir)
  const root = await stat(repo.root)
  return { repo, files, fingerprint: digest([repo.root, `${root.dev}:${root.ino}`, gitDir, repo.head, files]) }
}

export async function applyLocalRollback(plan) {
  const { repo, files } = plan
  const tracked = new Set(files.filter(({ action, entry }) => action === 'restore' || entry).map(({ path }) => path))
  try {
    if (tracked.size) {
      await repo.git(['--literal-pathspecs', 'restore', `--source=${repo.head}`, '--staged', '--worktree', '--no-recurse-submodules',
        '--pathspec-from-file=-', '--pathspec-file-nul'], 'utf8', { input: `${[...tracked].join('\0')}\0`, write: true })
    }
    for (const { path, disk } of files) {
      if (tracked.has(path)) continue
      if (await diskState(repo.root, path) !== disk) throw new Error(staleRollback)
      await unlink(join(repo.root, path))
    }
  } catch (error) {
    throw new Error(`Откат прерван, часть изменений могла быть применена. Проверьте список файлов. ${error.message}`)
  }
  return { total: files.length }
}
