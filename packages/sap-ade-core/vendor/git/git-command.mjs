import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export function runGit(args, options = {}) {
  return run('git', args, {
    ...options, windowsHide: true, env: { ...(options.env ?? process.env), GIT_OPTIONAL_LOCKS: '0' }
  })
}
