import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { UserError } from '../../domain/user-error.ts'
import { projectStateFolder } from '../state.ts'
import { PackageManager, type MissingPackage } from './package-manager.ts'

/** The part of package.json and of "npm ls --json" that this class uses. */
interface PackageLists {
  dependencies?: Record<string, unknown>
  devDependencies?: Record<string, unknown>
}

interface InstalledPackage {
  /** Absent when package.json lists the package and node_modules does not have it. */
  version?: string
}

/** The development dependencies in package.json. The record is outside the project, because package.json has no groups. */
export class NpmPackages extends PackageManager {
  readonly language = 'npm'

  /** The name without a version, for example "@scope/tool" for "@scope/tool@1.2". */
  static nameOf(requirement: string): string {
    return requirement.replace(/(?<=.)@.*$/, '')
  }

  missing(wanted: string[]): MissingPackage[] {
    this.#listed()
    return wanted.filter((requirement) => !this.#installedVersion(requirement)).map((requirement) => {
      const installed = this.#installedVersion(NpmPackages.nameOf(requirement))
      return installed ? { requirement, installed } : { requirement }
    })
  }

  install(requirements: string[]): void {
    const listed = this.#listed()
    const own = requirements.filter((requirement) => listed.includes(NpmPackages.nameOf(requirement)))
    const added = requirements.filter((requirement) => !own.includes(requirement))
    // Without --save-dev, npm keeps a package of the project in its list.
    if (own.length > 0) this.change('npm install', own)
    if (added.length > 0) this.change('npm install --save-dev', added)
    this.#writeRecord([...this.#record(), ...added.map(NpmPackages.nameOf)])
  }

  unused(needed: string[]): string[] {
    const names = needed.map(NpmPackages.nameOf)
    return this.#record().filter((name) => !names.includes(name))
  }

  uninstall(names: string[]): void {
    this.change('npm uninstall', names)
    this.#writeRecord(this.#record().filter((name) => !names.includes(name)))
  }

  /** The names in package.json. */
  #listed(): string[] {
    const file = join(this.project, 'package.json')
    if (!existsSync(file)) throw new UserError(`A guardrail needs npm packages, but ${file} does not exist.`)
    const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(file, 'utf8')) as PackageLists
    return [...Object.keys(dependencies), ...Object.keys(devDependencies)]
  }

  /** Nothing, when no installed version is in the range of the requirement. */
  #installedVersion(requirement: string): string | undefined {
    // npm also prints the list when it finds a problem, so the exit code does not matter.
    const { stdout, stderr } = this.read(`npm ls --json --depth=0 -- '${requirement.replaceAll("'", '')}'`)
    if (!stdout.trim()) throw new UserError(`npm cannot read the packages of ${this.project}.\n${stderr}`)
    const { dependencies = {} } = JSON.parse(stdout) as PackageLists
    return (dependencies[NpmPackages.nameOf(requirement)] as InstalledPackage | undefined)?.version
  }

  #recordFile(): string {
    return join(projectStateFolder(this.project), 'installed.json')
  }

  #record(): string[] {
    const file = this.#recordFile()
    const { npm = [] } = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { npm?: string[] } : {}
    return npm
  }

  #writeRecord(names: string[]): void {
    writeFileSync(this.#recordFile(), JSON.stringify({ npm: [...new Set(names)].sort() }, null, 2))
  }
}
