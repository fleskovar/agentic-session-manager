import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { stringify } from 'yaml'
import type { Person } from '../domain/interviewer.ts'
import type { PackageReference, SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import { Apm } from '../infrastructure/apm.ts'

const APM_ADDRESS = 'https://github.com/microsoft/apm'

/** The coding agent that reads the package. The names are targets of apm. */
export type Harness = 'opencode' | 'claude'

/** The packages of a session, in its own folder. */
export class AgentPackage {
  readonly #folder: string
  readonly #sessionType: SessionType
  readonly #harness: Harness
  readonly #apm: Apm

  constructor(folder: string, sessionType: SessionType, harness: Harness = 'opencode') {
    this.#folder = folder
    this.#sessionType = sessionType
    this.#harness = harness
    this.#apm = new Apm(folder)
  }

  /** Before the logins: waits while the person installs apm, if a session type has packages. Without a person, it stops with the address of apm. */
  static async prepare(sessionTypes: SessionType[], person: Person): Promise<void> {
    const packages = sessionTypes.map((sessionType) => new AgentPackage(process.cwd(), sessionType))
    const first = packages.find((agentPackage) => !agentPackage.#isEmpty())
    while (first && !first.canInstall()) {
      const need = `The session type "${first.#sessionType.name}" needs the program apm.`
      if (!person.isPresent) throw new UserError(`${need} Install it from ${APM_ADDRESS}.`)
      if (!await person.confirm(`${need}\nInstall it in a second terminal: ${APM_ADDRESS}\nTry again?`)) {
        throw new UserError('Nothing started, because apm is absent. To continue, run the same command again.')
      }
    }
  }

  /** False when the session type has packages and the program apm is absent. */
  canInstall(): boolean {
    return this.#isEmpty() || this.#apm.isInstalled()
  }

  /** Writes apm.yml, runs the package commands, then runs "apm install" and "apm compile". */
  install(): void {
    const { name, apm, apm_commands, mcp } = this.#sessionType
    if (this.#isEmpty()) return
    const dependencies = { apm: apm.map((dependency) => this.#absoluteDependency(dependency)), mcp }
    // A package command, such as "cdec apm install", adds its package to this file and reads the target from it.
    writeFileSync(join(this.#folder, 'apm.yml'), stringify({ name, version: '1.0.0', targets: [this.#harness], dependencies }))
    for (const command of apm_commands) this.#runCommand(command)
    this.#apm.run('install', '--target', this.#harness)
    // "apm install" does not install instructions for OpenCode. "apm compile" writes them to AGENTS.md.
    if (this.#harness === 'opencode' && apm.length + apm_commands.length > 0) this.#apm.run('compile', '--target', 'opencode')
  }

  #isEmpty(): boolean {
    const { apm, apm_commands, mcp } = this.#sessionType
    return apm.length + apm_commands.length + mcp.length === 0
  }

  #runCommand(command: string): void {
    console.error(`Package: ${command}`)
    this.#requireSuccess(command, spawnSync(command, { cwd: this.#folder, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  }

  #requireSuccess(command: string, { status, signal, stdout, stderr }: SpawnSyncReturns<string>): void {
    if (status !== 0) throw new UserError(`"${command}" failed with ${signal ?? `exit code ${status}`}:\n${stdout}${stderr}`)
  }

  #absoluteDependency(dependency: PackageReference): PackageReference {
    const { folder } = this.#sessionType
    if (typeof dependency === 'string') return /^\.\.?\//.test(dependency) ? resolve(folder, dependency) : dependency
    // In a git dependency, "path" is a folder in that repository.
    if (typeof dependency.path !== 'string' || 'git' in dependency) return dependency
    return { ...dependency, path: resolve(folder, dependency.path) }
  }
}
