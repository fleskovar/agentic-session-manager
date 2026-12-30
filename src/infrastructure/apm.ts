import { spawnSync } from 'node:child_process'
import { UserError } from '../domain/user-error.ts'

interface TargetRow {
  target: string
  status: 'active' | 'inactive'
}

/** Runs the program apm in one folder. */
export class Apm {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = folder
  }

  isInstalled(): boolean {
    return spawnSync('apm', ['--version'], { cwd: this.#folder }).error === undefined
  }

  /** Returns the output. A failure of apm is an error with this output. */
  run(...args: string[]): string {
    const { error, status, signal, stdout, stderr } = spawnSync('apm', args, { cwd: this.#folder, encoding: 'utf8' })
    if (error) throw new UserError(`Cannot run apm: ${error.message}. Install it from https://github.com/microsoft/apm.`)
    if (status !== 0) throw new UserError(`"apm ${args.join(' ')}" failed with ${signal ?? `exit code ${status}`}:\n${stdout}${stderr}`)
    return stdout
  }

  /** The harnesses that apm finds in the folder, for example "claude". */
  activeTargets(): string[] {
    const rows = JSON.parse(this.run('targets', '--json')) as TargetRow[]
    return rows.filter(({ status }) => status === 'active').map(({ target }) => target)
  }
}
