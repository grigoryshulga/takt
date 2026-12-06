import { realpath } from 'node:fs/promises'
import { compareSnapshots } from './diff.mjs'
import { runGit } from './git-command.mjs'
import { readRelativeFile, validRelativePath } from './safe-file.mjs'

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const maxFileSize = 1_000_000

export const literal = (path) => `:(literal)${path}`
export const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
export const isConflict = (flags) => flags.includes('U') || ['AA', 'DD'].includes(flags)
export const hasStaged = (flags) => flags[0] !== ' ' && flags[0] !== '?'
export const hasUnstaged = (flags) => flags[1] !== ' '

export function validPath(path) {
  return validRelativePath(path)
}

export function text(bytes) {
  if (bytes === null) return null
  const value = decoder.decode(bytes)
  if (value.includes('\0')) throw new Error('Двоичный файл.')
  return value
}

function status(before, after) {
  if (before === null && after !== null) return 'added'
  if (after === null && before !== null) return 'deleted'
  return before?.equals(after) || (before === null && after === null) ? 'unchanged' : 'modified'
}

export async function openLocalGit(path, signal, { isolated = false, noLazyFetch = false } = {}) {
  const root = await realpath(path)
  const env = { ...process.env }
  if (isolated) {
    for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key]
  }
  if (noLazyFetch) env.GIT_NO_LAZY_FETCH = '1'
  const git = (args, encoding = 'utf8', { input, write = false } = {}) => {
    const command = runGit(isolated ? ['-c', 'core.fsmonitor=false', ...args] : args, {
      cwd: root, signal: write ? undefined : signal, encoding, maxBuffer: 8 * 1024 * 1024, env
    })
    if (input !== undefined) {
      command.child.stdin.on('error', () => {}) // A failed Git command can close stdin before reading it.
      command.child.stdin.end(input)
    }
    return command
  }
  let prefix
  let head
  try {
    const { stdout } = await git(['rev-parse', '--show-prefix', '--verify', 'HEAD'])
    const lines = stdout.split(/\r?\n/)
    prefix = (lines[0] ?? '').trim()
    head = (lines[1] ?? '').trim() || null
  } catch (error) {
    if (error.code !== 128) throw error
    prefix = (await git(['rev-parse', '--show-prefix'])).stdout.trim()
    head = null
  }
  if (prefix) {
    throw new Error('Откройте корень локального Git-worktree.')
  }

  async function blob(revision, path) {
    if (!validPath(path) || (revision !== '' && !sha.test(revision))) throw new Error('Некорректный путь или Git-база.')
    try {
      const { stdout } = await git(['cat-file', 'blob', `${revision}:${path}`], 'buffer')
      if (stdout.length > maxFileSize) throw new Error('Файл слишком велик для сравнения.')
      return stdout
    } catch (error) {
      if (error.code === 128) return null
      throw error
    }
  }

  async function disk(path) {
    if (!validPath(path)) throw new Error('Некорректный путь файла.')
    try {
      return (await readRelativeFile(root, path, { maxBytes: maxFileSize, signal })).bytes
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }

  async function assertBase(baseline) {
    if (!head || !sha.test(baseline?.sha) || !Array.isArray(baseline.paths) || !baseline.paths.length ||
        !baseline.paths.every(validPath)) throw new Error('Сначала зафиксируйте Git-базу объекта из SAP.')
    await git(['merge-base', '--is-ancestor', baseline.sha, head]).catch(() => {
      signal?.throwIfAborted()
      throw new Error('Git-база SAP отсутствует в истории этого worktree.')
    })
  }

  return { root, head, git, blob, disk, assertBase }
}

export function baselinesByPath(baselines) {
  const mapped = new Map()
  for (const [key, baseline] of Object.entries(baselines ?? {})) {
    if (!sha.test(baseline?.sha) || !Array.isArray(baseline.paths)) continue
    for (const path of baseline.paths.filter(validPath)) {
      if (mapped.has(path)) mapped.set(path, null)
      else mapped.set(path, { key, sha: baseline.sha, transport: baseline.transport ?? null })
    }
  }
  return mapped
}

export async function worktreeStatus(repo, options = []) {
  const { stdout } = await repo.git(['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', ...options], 'buffer')
  const paths = new Map()
  for (const row of decoder.decode(stdout).split('\0').filter(Boolean)) {
    const path = row.slice(3)
    const flags = row.slice(0, 2)
    const previous = paths.get(path)
    // A staged deletion and an untracked replacement can name the same path.
    paths.set(path, previous && (previous === '??' || flags === '??') ? 'D?' : flags)
  }
  return paths
}

export async function branchCreation(repo, savedFork) {
  if (!repo.head) return null
  try {
    let fork = savedFork
    if (fork == null) {
      const { stdout: ref } = await repo.git(['symbolic-ref', '--quiet', 'HEAD'])
      const { stdout } = await repo.git(['reflog', 'show', '--format=%H', '--grep-reflog=^branch: Created from ', '-1', ref.trim()])
      fork = stdout.trim()
    }
    if (!sha.test(fork)) return null
    await repo.git(['merge-base', '--is-ancestor', fork, repo.head])
    return fork
  } catch (error) {
    if (error.code === 1 || error.code === 128) return null
    throw error
  }
}

export async function committedChanges(repo, base, paths) {
  const files = new Map()
  if (!repo.head || !base || base === repo.head || !paths.length) return files
  try {
    const { stdout } = await repo.git(['diff', '--name-status', '--no-renames', '-z', base, repo.head, '--', ...paths])
    const fields = stdout.split('\0')
    for (let i = 0; i + 1 < fields.length; i += 2) files.set(fields[i + 1], fields[i])
  } catch (error) {
    if (error.code !== 128) throw error
  }
  return files
}

export async function changedPaths(repo, byPath, flagsByPath, committedByBase) {
  const paths = flagsByPath ? new Map(flagsByPath) : await worktreeStatus(repo)
  const groups = new Map()
  for (const [path, baseline] of byPath) {
    if (!baseline || paths.has(path)) continue
    const precomputed = committedByBase?.get(baseline.sha)
    if (precomputed && (precomputed.has(path) || precomputed.completeForAbap && /\.abap$/i.test(path))) {
      if (precomputed.get(path)) paths.set(path, '  ')
      continue
    }
    if (!groups.has(baseline.sha)) groups.set(baseline.sha, [])
    groups.get(baseline.sha).push(literal(path))
  }
  await Promise.all([...groups].map(async ([revision, candidates]) => {
    if (!repo.head) return
    try {
      const { stdout } = await repo.git(['diff', '--name-only', '--no-renames', '-z', revision, repo.head, '--', ...candidates])
      for (const path of stdout.split('\0').filter(Boolean)) paths.set(path, '  ')
    } catch (error) {
      if (error.code !== 128) throw error
    }
  }))
  return paths
}

export async function filePair(repo, path, side, baseline) {
  const from = side === 'base' ? repo.blob(baseline.sha, path) :
    side === 'unstaged' ? repo.blob('', path) : repo.head ? repo.blob(repo.head, path) : null
  const to = side === 'staged' ? repo.blob('', path) : repo.disk(path)
  return Promise.all([from, to])
}

export async function compare(path, before, after, signal) {
  const change = status(before, after)
  if (change === 'unchanged') return { status: change, added: 0, deleted: 0, patch: '' }
  const snapshot = (bytes) => bytes === null ? new Map() : new Map([[path, text(bytes)]])
  try {
    const diff = await compareSnapshots(snapshot(before), snapshot(after), signal)
    const [file] = diff.fileChanges
    return { status: change, added: file?.added ?? null, deleted: file?.deleted ?? null, patch: diff.patch }
  } catch (error) {
    signal?.throwIfAborted()
    if (!(error instanceof TypeError) && error?.message !== 'Двоичный файл.') throw error
    return { status: change, added: null, deleted: null, patch: '' }
  }
}
