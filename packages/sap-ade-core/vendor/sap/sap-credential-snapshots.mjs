import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { DEFAULT_CORE_CONFIG, bindHostConfig, hostConfig } from '../config.mjs'

const run = promisify(execFile)
const snapshotName = /^session-([1-9]\d{0,9})-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const cleanupOptions = { recursive: true, force: true, maxRetries: 3 }
const fileOptions = { mode: 0o600, flag: 'wx' }
const windows = process.platform === 'win32'
const rootError = () => Object.assign(new Error('Не удалось подтвердить защищённый каталог снимков реквизитов SAP.'), {
  code: 'SAP_CREDENTIAL_SNAPSHOT_DIRECTORY'
})
const cleanupError = () => Object.assign(new Error('Не удалось удалить временные снимки реквизитов SAP.'), {
  code: 'SAP_CREDENTIAL_SNAPSHOT_CLEANUP'
})
const emitWarning = ({ message, code }) => process.emitWarning(message, { code })

async function statIfPresent(path) {
  return lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
}

async function verifyWindowsRoot(path, create) {
  const systemRoot = process.env.SystemRoot
  if (!/^[A-Za-z]:[\\/]/.test(systemRoot ?? '')) throw rootError()
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const encodedPath = Buffer.from(path, 'utf16le').toString('base64')
  const script = `
$ErrorActionPreference = 'Stop'
$path = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedPath}'))
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User
$identity.Dispose()
$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
if (${create ? '$true' : '$false'}) {
  $security = [Security.AccessControl.DirectorySecurity]::new()
  $security.SetOwner($sid)
  $security.SetAccessRuleProtection($true, $false)
  $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inherit, 'None', 'Allow'))
  [void][IO.Directory]::CreateDirectory($path, $security)
}
$item = [IO.DirectoryInfo]::new($path)
if (!$item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }
$acl = $item.GetAccessControl()
$rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value -or
    $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -cne $sid.Value -or
    $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl' -or
    $rules[0].InheritanceFlags -ne $inherit -or $rules[0].PropagationFlags -ne 'None') { exit 1 }
`
  await run(powershell, ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { env: { SystemRoot: systemRoot }, windowsHide: true, timeout: 10_000, maxBuffer: 4096 })
}

function privateDirectory(info) {
  return info?.isDirectory() && (windows || info.uid === process.geteuid() && (info.mode & 0o7777) === 0o700)
}

async function verifiedRoot(root, create) {
  try {
    const path = root()
    const parent = await realpath(dirname(path))
    const directory = join(parent, basename(path))
    if (!create && !await statIfPresent(directory)) return null
    if (windows) {
      await verifyWindowsRoot(directory, create)
    } else {
      const home = await lstat(parent)
      if (!home.isDirectory() || home.uid !== process.geteuid() || (home.mode & 0o022)) throw rootError()
      if (create) await mkdir(directory, { mode: 0o700 }).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
    }
    if (!privateDirectory(await lstat(directory))) throw rootError()
    return directory
  } catch {
    throw rootError()
  }
}

function pidIsGone(pid) {
  if (pid === process.pid || pid > 0x7fffffff) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    // Permission errors and reused PIDs are treated as potentially live.
    return error.code === 'ESRCH'
  }
}

export function createCredentialSnapshots({
  root, dirName = DEFAULT_CORE_CONFIG.credentialSnapshotDirName, remove = rm, warn = emitWarning
} = {}) {
  root ??= () => join(homedir(), dirName)
  async function sweep(create = false) {
    const directory = await verifiedRoot(root, create)
    if (directory === null) return null
    let failed = false
    try {
      for (const name of await readdir(directory)) {
        const match = snapshotName.exec(name)
        if (!match || !pidIsGone(Number(match[1]))) continue
        const path = join(directory, name)
        try {
          const info = await statIfPresent(path)
          if (!info) continue
          if (!privateDirectory(info)) throw cleanupError()
          await remove(path, cleanupOptions)
        } catch {
          failed = true
        }
      }
    } catch {
      throw cleanupError()
    }
    if (failed) throw cleanupError()
    return directory
  }

  async function acquireSnapshot(login) {
    const parent = await sweep(true)
    const directory = join(parent, `session-${process.pid}-${randomUUID()}`)
    try {
      await mkdir(directory, { mode: 0o700 })
    } catch {
      throw rootError()
    }
    let released = false
    const release = async () => {
      if (released) return
      released = true
      try {
        await remove(directory, cleanupOptions)
      } catch {
        await warn(cleanupError())
      }
    }
    try {
      if (!privateDirectory(await lstat(directory))) throw rootError()
      const userFile = join(directory, 'user')
      const passwordFile = join(directory, 'password')
      await writeFile(userFile, login.user, fileOptions)
      await writeFile(passwordFile, login.password, fileOptions)
      return { files: { SAP_USER_FILE: userFile, SAP_PASSWORD_FILE: passwordFile }, directory, release }
    } catch {
      await release()
      throw new Error('Не удалось подготовить файлы реквизитов адаптера SAP.')
    }
  }

  async function withSnapshot(login, action) {
    const lease = await acquireSnapshot(login)
    try {
      return await action(lease.files)
    } finally {
      await lease.release()
    }
  }

  return { sweep, acquireSnapshot, withSnapshot }
}

let workerLog
async function reportWarning(error) {
  try {
    if (workerLog) {
      await workerLog(error.message)
      return
    }
  } catch {
    // Fall back to stderr if the worker logger is unavailable.
  }
  emitWarning(error)
}

export function credentialSnapshotsFor(config = DEFAULT_CORE_CONFIG) {
  return createCredentialSnapshots({ dirName: config.credentialSnapshotDirName, warn: reportWarning })
}

// Core-internal callers share one snapshot provider. A host adapter binds its
// own directory names once at startup so a pooled adapter session and the
// startup sweep always agree on the location (see config.mjs).
export const bindCredentialSnapshots = (config) => bindHostConfig(config)

export const credentialSnapshots = Object.freeze({
  sweep: (create) => credentialSnapshotsFor(hostConfig()).sweep(create),
  acquireSnapshot: (login) => credentialSnapshotsFor(hostConfig()).acquireSnapshot(login),
  withSnapshot: (login, action) => credentialSnapshotsFor(hostConfig()).withSnapshot(login, action)
})

// Every credential directory this host has ever used is swept on startup, so a
// crashed session never leaves a readable login behind after a migration. The
// sweep also binds the host config, because a host that initialises the core
// directly never loads the worker shims that would bind it.
export function sweepCredentialSnapshotsOnStartup(log, config = DEFAULT_CORE_CONFIG) {
  workerLog = log
  bindHostConfig(config)
  const names = new Set([config.credentialSnapshotDirName, ...(config.credentialRedactionMarkers ?? [])])
  return Promise.all([...names].filter(Boolean).map((dirName) =>
    createCredentialSnapshots({ dirName, warn: reportWarning }).sweep().catch(reportWarning)))
}
