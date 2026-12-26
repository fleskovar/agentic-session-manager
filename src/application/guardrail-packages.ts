import { isDeepStrictEqual } from 'node:util'
import type { GuardrailDefinition } from '../domain/guardrail.ts'
import type { Person } from '../domain/interviewer.ts'
import type { ProjectConfig } from '../domain/project.ts'
import type { SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import type { WorkerSettings } from '../domain/worker.ts'
import { GuardrailCatalog } from '../infrastructure/guardrails/guardrail-catalog.ts'
import { NpmPackages } from '../infrastructure/packages/npm-packages.ts'
import type { MissingPackage, PackageManager } from '../infrastructure/packages/package-manager.ts'
import { PythonPackages } from '../infrastructure/packages/python-packages.ts'

/** The packages that a set of guardrails needs. */
export class GuardrailPackages {
  readonly #guardrails: GuardrailDefinition[]
  readonly #managers: PackageManager[]
  readonly #person: Person

  /** `project` is the folder where the guardrails run. */
  constructor(guardrails: GuardrailDefinition[], config: ProjectConfig, project: string, person: Person) {
    this.#guardrails = guardrails
    this.#managers = [new PythonPackages(project, config.tools.python), new NpmPackages(project)]
    this.#person = person
  }

  /** The guardrails of a worker, and also those that only one of its routes selects. */
  static guardrailsOf(project: string, sessionType: SessionType, worker: WorkerSettings): GuardrailDefinition[] {
    const lists = [sessionType.guardrails, ...worker.route.map(({ set }) => set.guardrails ?? sessionType.guardrails)]
    const catalog = new GuardrailCatalog(project)
    // One list at a time: two routes can use one name with different options.
    const guardrails = lists.flatMap((references) => catalog.load(GuardrailCatalog.select(references, worker.guardrails)))
    return guardrails.filter((guardrail, index) => guardrails.findIndex((other) => isDeepStrictEqual(other, guardrail)) === index)
  }

  /** Before a session: offers to install what is missing. Without a person, it stops with the command. */
  async prepare(): Promise<void> {
    for (const manager of this.#managers) {
      const missing = this.#missing(manager)
      if (missing.length === 0) continue
      const need = `The guardrails need these ${manager.language} packages: ${GuardrailPackages.#describe(missing)}.`
      if (!this.#person.isPresent || !await this.#person.confirm(`${need}\nInstall them now?`)) {
        throw new UserError(`${need} To install them: agent guardrails install`)
      }
      this.#install(manager, missing)
    }
  }

  /** The command "agent guardrails install". */
  async install(): Promise<void> {
    for (const manager of this.#managers) {
      if (this.#needed(manager).length === 0) continue
      const missing = this.#missing(manager)
      if (missing.length === 0) console.log(`${manager.language}: all dependencies are available.`)
      else if (await this.#person.confirm(`Install these ${manager.language} packages: ${GuardrailPackages.#describe(missing)}?`)) this.#install(manager, missing)
    }
  }

  /** The command "agent guardrails prune". */
  async prune(): Promise<void> {
    for (const manager of this.#managers) {
      const unused = manager.unused(this.#needed(manager))
      if (unused.length === 0) {
        console.log(`${manager.language}: nothing to delete.`)
      } else if (await this.#person.confirm(`Delete these ${manager.language} packages: ${unused.join(', ')}?`)) {
        manager.uninstall(unused)
        console.log(`${manager.language}: deleted ${unused.join(', ')}.`)
      }
    }
  }

  #needed(manager: PackageManager): string[] {
    return [...new Set(this.#guardrails.flatMap(({ dependencies }) => dependencies[manager.language]))]
  }

  /** Without a needed package, no program runs. */
  #missing(manager: PackageManager): MissingPackage[] {
    const needed = this.#needed(manager)
    return needed.length === 0 ? [] : manager.missing(needed)
  }

  #install(manager: PackageManager, missing: MissingPackage[]): void {
    const requirements = missing.map(({ requirement }) => requirement)
    manager.install(requirements)
    console.error(`${manager.language}: installed ${requirements.join(', ')}.`)
  }

  static #describe(missing: MissingPackage[]): string {
    return missing.map(({ requirement, installed }) => (installed ? `${requirement} (installed: ${installed})` : requirement)).join(', ')
  }
}
