import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { stringify } from 'yaml'
import type { PackageReference, SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'

/** The packages of a session, in its own folder. */
export class AgentPackage {
  readonly #folder: string
  readonly #sessionType: SessionType

  constructor(folder: string, sessionType: SessionType) {
    this.#folder = folder
    this.#sessionType = sessionType
  }

  /** Writes apm.yml, runs the package commands, then runs "apm install" and "apm compile". */
  install(): void {
    const { name, apm, apm_commands, mcp } = this.#sessionType
    if (apm.length + apm_commands.length + mcp.length === 0) return
    const dependencies = { apm: apm.map((dependency) => this.#absoluteDependency(dependency)), mcp }
    // A package command, such as "cdec apm install", adds its package to this file and reads the target from it.
    writeFileSync(join(this.#folder, 'apm.yml'), stringify({ name, version: '1.0.0', targets: ['opencode'], dependencies }))
    for (const command of apm_commands) this.#runCommand(command)
    this.#runApm(['install', '--target', 'opencode'])
    // "apm install" does not install instructions for OpenCode. "apm compile" writes them to AGENTS.md.
    if (apm.length + apm_commands.length > 0) this.#runApm(['compile', '--target', 'opencode'])
  }

  #runCommand(command: string): void {
    console.error(`Package: ${command}`)
    this.#requireSuccess(command, spawnSync(command, { cwd: this.#folder, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  }

  #runApm(args: string[]): void {
    const result = spawnSync('apm', args, { cwd: this.#folder, encoding: 'utf8' })
    if (result.error) throw new UserError(`Cannot run apm: ${result.error.message}. Install it from https://github.com/microsoft/apm.`)
    this.#requireSuccess(`apm ${args.join(' ')}`, result)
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
