import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

/** The folder for data that must stay after a session and must not be in the project. */
export function stateFolder(...path: string[]): string {
  const folder = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'agentic-session-manager', ...path)
  mkdirSync(folder, { recursive: true })
  return folder
}

export function projectStateFolder(project: string): string {
  const id = createHash('sha256').update(project).digest('hex').slice(0, 12)
  return stateFolder('projects', `${basename(project)}-${id}`)
}
