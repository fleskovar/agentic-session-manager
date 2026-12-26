import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import type { GuardrailDependencies } from '../../domain/guardrail.ts'
import { UserError } from '../../domain/user-error.ts'

/** A package that the environment does not have, or has with a wrong version. */
export interface MissingPackage {
  /** The entry of the guardrail, for example "pytest>=8". */
  requirement: string
  /** The wrong version that is installed. */
  installed?: string
}

/** Installs and deletes the packages of one language for the guardrails. */
export abstract class PackageManager {
  abstract readonly language: keyof GuardrailDependencies
  protected readonly project: string

  constructor(project: string) {
    this.project = project
  }

  abstract missing(wanted: string[]): MissingPackage[]

  /** Installs the packages and records that the tool added them. */
  abstract install(requirements: string[]): void

  /** The names of the packages that the tool added and that no guardrail needs. */
  abstract unused(needed: string[]): string[]

  /** Deletes the packages and their record. */
  abstract uninstall(names: string[]): void

  /** Runs a command that changes packages. The person sees its output. */
  protected change(command: string, packages: string[]): void {
    const names = packages.map((name) => `'${name.replaceAll("'", '')}'`).join(' ')
    const { status } = spawnSync(`${command} -- ${names}`, { cwd: this.project, shell: true, stdio: ['ignore', 2, 2] })
    if (status !== 0) throw new UserError(`The command failed with exit code ${status}: ${command} -- ${names}`)
  }

  /** Runs a command that only reads. */
  protected read(command: string, input = ''): SpawnSyncReturns<string> {
    return spawnSync(command, { cwd: this.project, shell: true, encoding: 'utf8', input })
  }
}
