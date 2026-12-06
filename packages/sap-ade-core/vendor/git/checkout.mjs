import { runGit } from './git-command.mjs'
import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { classParts, compareSources, localSources, sourceText } from './diff.mjs'

const literal = (path) => `:(literal)${path}`
const normalizeLines = (text) => text.replaceAll('\r\n', '\n')
const git = (root, args, signal) => runGit(args, { cwd: root, signal, maxBuffer: 8 * 1024 * 1024 })
const headAt = async (root, signal) => (await git(root, ['rev-parse', '--verify', 'HEAD'], signal)).stdout.trim()

function sourceFiles(prefix, target, source) {
  const valid = (lines) => Array.isArray(lines) && lines.every((line) => typeof line === 'string' && !/[\r\n\0]/.test(line))
  if (source?.type !== target.type || source.name !== target.name || typeof source.etag !== 'string' ||
      !source.etag || !valid(source.lines) || !source.lines.length) {
    throw new Error('Для выгрузки SAP должен вернуть исходник и ETag выбранного объекта.')
  }
  if (target.type === 'FUNCTION') {
    if (typeof source.group !== 'string' || !/^[A-Z\d_/]+$/i.test(source.group) ||
        (source.function?.state != null && source.function.state !== 'ACTIVE')) {
      throw new Error('SAP должен вернуть активный исходник и группу функционального модуля.')
    }
    const encode = (name) => name.toLowerCase().replaceAll('/', '#')
    return new Map([[`${encode(source.group)}.fugr.${encode(target.name)}.abap`, sourceText(source.lines)]])
  }
  const files = new Map([[`${prefix}.abap`, sourceText(source.lines)]])
  if (target.type !== 'CLASS') return files
  if (source.locals != null && (typeof source.locals !== 'object' || Array.isArray(source.locals))) {
    throw new Error('SAP вернул некорректные локальные секции класса.')
  }
  for (const [key, suffix] of Object.entries(classParts)) {
    const lines = source.locals?.[key]
    if (lines == null) continue
    if (!valid(lines)) throw new Error('SAP вернул некорректную локальную секцию класса.')
    if (lines.length) files.set(`${prefix}.${suffix}.abap`, sourceText(lines))
  }
  return files
}

async function sourceDirectory(root) {
  const config = join(root, '.abapgit.xml')
  const info = await lstat(config).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (info === null) return ['src']
  if (!info.isFile()) throw new Error('.abapgit.xml должен быть обычным локальным файлом.')
  const xml = await readFile(config, 'utf8')
  const folder = xml.match(/<STARTING_FOLDER>\s*([^<]*?)\s*<\/STARTING_FOLDER>/i)?.[1]
  if (folder === undefined) return ['src']
  const segments = folder.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  if (segments.some((part) => !/^[A-Za-z\d_.-]+$/.test(part) || ['.', '..', '.git'].includes(part.toLowerCase()))) {
    throw new Error('Укажите безопасный STARTING_FOLDER в .abapgit.xml.')
  }
  return segments
}

async function ensureDirectory(root, segments) {
  let current = root
  for (const segment of segments) {
    current = join(current, segment)
    await mkdir(current).catch((error) => { if (error.code !== 'EEXIST') throw error })
    if (!(await lstat(current)).isDirectory()) throw new Error('Каталог выгрузки должен находиться внутри worktree без символьных ссылок.')
  }
}

async function cleanNewFiles(root, originalHead, created) {
  if (await headAt(root) !== originalHead) return false
  for (const [path, text] of created) {
    const indexed = await git(root, ['diff', '--cached', '--name-only', '--', literal(path)])
    if (indexed.stdout || await readFile(join(root, path), 'utf8').catch(() => null) !== text) return false
  }
  if (created.length) {
    const indexed = await git(root, ['ls-files', '-z', '--cached', '--', ...created.map(([path]) => literal(path))])
    const paths = indexed.stdout.split('\0').filter(Boolean)
    if (paths.length) await git(root, ['restore', '--staged', '--', ...paths.map(literal)])
  }
  for (const [path] of created) await unlink(join(root, path))
  return true
}

async function commitSources(root, segments, files, originalHead, name, signal) {
  const paths = [...files.keys()].map((filename) => [...segments, filename].join('/'))
  const contents = [...files.values()]
  try {
    const ignored = await git(root, ['check-ignore', '--', ...paths], signal)
    throw new Error(`Git игнорирует файл выгрузки: ${ignored.stdout.trim()}.`)
  } catch (error) {
    if (error.code !== 1) throw error
  }
  await git(root, ['var', 'GIT_AUTHOR_IDENT'], signal)
  await git(root, ['var', 'GIT_COMMITTER_IDENT'], signal)
  signal?.throwIfAborted()
  await ensureDirectory(root, segments)
  const created = []
  let committed = false
  let sha
  try {
    for (const [index, text] of contents.entries()) {
      signal?.throwIfAborted()
      const file = await open(join(root, paths[index]), 'wx')
      created.push([paths[index], text])
      try {
        await file.writeFile(text, 'utf8')
      } finally {
        await file.close()
      }
    }
    const args = paths.map(literal)
    // Intent-to-add admits new files to a path-limited commit while preserving other staged paths.
    await git(root, ['add', '--intent-to-add', '--', ...args], signal)
    if (await headAt(root, signal) !== originalHead) throw new Error('HEAD изменился во время выгрузки.')
    for (const [path, text] of created) {
      if (await readFile(join(root, path), 'utf8') !== text) throw new Error('Исходник изменился во время выгрузки.')
    }
    signal?.throwIfAborted()
    // Let Git finish committing and updating the index together, even if the panel closes.
    await git(root, ['commit', '--only', '-m', `Выгружено из SAP: ${name}`, '--', ...args])
    committed = true
    sha = await headAt(root)
    const changed = await git(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', sha])
    const committedPaths = changed.stdout.split('\0').filter(Boolean).sort()
    if (committedPaths.join('\0') !== [...paths].sort().join('\0')) throw new Error('Состав базового коммита изменился.')
    for (const [index, path] of paths.entries()) {
      const blob = await git(root, ['show', `${sha}:${path}`])
      if (normalizeLines(blob.stdout) !== contents[index]) throw new Error(`Git изменил содержимое ${path}.`)
    }
  } catch (error) {
    if (committed || !(await cleanNewFiles(root, originalHead, created).catch(() => false))) {
      throw new Error(`Выгрузка остановлена. Проверьте Git и файлы объекта перед повтором${sha ? ` (коммит ${sha})` : ''}. ${error.message}`)
    }
    throw error
  }
  return { sha, paths }
}

export async function checkoutSources(root, target, source, baseline, signal, includeDiff = true, diffOptions) {
  const realRoot = await realpath(root)
  const head = await headAt(realRoot, signal)
  const local = await localSources(realRoot, target, signal)
  const files = sourceFiles(local.prefix, target, source)
  const hash = createHash('sha256').update(JSON.stringify([...files])).digest('hex')
  const status = await git(realRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...local.pathspecs], signal)
  const blocked = async (message) => ({
    status: 'blocked', message, ...(includeDiff ? { diff: await compareSources(local, target, source, signal, diffOptions) } : {})
  })
  if (status.stdout) return blocked('У файлов объекта есть локальные изменения.')
  if (local.missingFromCheckout.length) return blocked('Часть отслеживаемых файлов отсутствует в рабочем дереве.')

  if (local.files.size) {
    if (local.files.size !== files.size) return blocked('Набор файлов объекта отличается от SAP.')
    const paths = []
    for (const [name, text] of files) {
      const file = local.files.get(name)
      if (!file?.actual) return blocked('Локальный комплект исходников отличается от SAP.')
      const blob = await git(realRoot, ['show', `${head}:${file.path}`], signal)
      const content = await readFile(file.actual, { encoding: 'utf8', signal })
      if ([blob.stdout, content].some((value) => normalizeLines(value) !== text)) {
        return blocked('Версия объекта в worktree или в HEAD отличается от SAP.')
      }
      paths.push(file.path)
    }
    if (await headAt(realRoot, signal) !== head) throw new Error('HEAD изменился во время проверки. Повторите выгрузку.')
    if (baseline && (baseline.hash !== hash || baseline.paths.join('\0') !== paths.join('\0'))) {
      return blocked('Сохранённая Git-база объекта отличается по содержимому или путям.')
    }
    if (baseline) {
      const ancestor = await git(realRoot, ['merge-base', '--is-ancestor', baseline.sha, head], signal).then(() => true, (error) => {
        if (error.code === 1 || error.code === 128) return false
        throw error
      })
      if (!ancestor) throw new Error('Сохранённый базовый коммит объекта отсутствует в текущей истории Git.')
    }
    return { status: 'ready', created: false, baseline: baseline ?? { sha: head, paths, etag: source.etag, hash } }
  }

  if (baseline) return blocked('Файлы сохранённой базы отсутствуют в worktree. Восстановите их из Git перед выгрузкой.')
  const segments = await sourceDirectory(realRoot)
  const commit = await commitSources(realRoot, segments, files, head, target.name, signal)
  return { status: 'ready', created: true, baseline: { ...commit, etag: source.etag, hash } }
}
