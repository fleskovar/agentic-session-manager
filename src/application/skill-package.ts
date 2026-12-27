import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { UserError } from '../domain/user-error.ts'
import { ApmManifest } from '../infrastructure/apm-manifest.ts'
import { Apm } from '../infrastructure/apm.ts'

/** The projects record this path in apm.yml, so keep the folder in each release. */
const PACKAGE = join(import.meta.dirname, '../../packages/asm')
// ponytail: the end of the path identifies the package. A different tool with a folder packages/asm would also match.
const PACKAGE_OF_AN_ASM = /^(~|\.{1,2})?\/(.*\/)?packages\/asm\/?$/
const CACHE_FOLDERS = ['_npx', '.cache', 'cache', 'caches']

/** Installs the package of this asm in a project, and removes it. The file apm.yml records the path of the installed asm. */
export class SkillPackage {
  readonly #project: string
  readonly #apm: Apm
  readonly #manifest: ApmManifest

  constructor(project: string) {
    this.#project = project
    this.#apm = new Apm(project)
    this.#manifest = new ApmManifest(project)
  }

  /** Adds `targets` to the targets of apm.yml. Returns the path that apm.yml records. */
  install(targets: string[]): string {
    const path = this.#recordedPath()
    const wanted = [...new Set([...this.#manifest.targets(), ...targets])]
    const names = wanted.length > 0 ? wanted : this.#apm.activeTargets()
    if (names.length === 0) throw new UserError('apm finds no harness in this project. Name one, for example: asm apm install --target claude')
    const options = ['--target', names.join(',')]
    this.#tryInstall(options)
    // apm refuses two packages with the same name.
    for (const old of this.#installed().filter((entry) => entry !== path)) this.#uninstall(old)
    this.#apm.run('install', path, ...options)
    // apm writes the targets only in a new file. Its next plain install removes the files of a target that is not in the file.
    if (wanted.length > this.#manifest.targets().length) this.#manifest.setTargets(wanted)
    return path
  }

  uninstall(): void {
    const installed = this.#installed()
    if (installed.length === 0) throw new UserError(`The file apm.yml in ${this.#project} has no package of asm.`)
    for (const path of installed) this.#uninstall(path)
  }

  /** A failure here, for example an unknown target, keeps the earlier install as it is. */
  #tryInstall(options: string[]): void {
    const emptyFolder = mkdtempSync(join(tmpdir(), 'asm-apm-'))
    try {
      new Apm(emptyFolder).run('install', PACKAGE, '--dry-run', ...options)
    } finally {
      rmSync(emptyFolder, { recursive: true, force: true })
    }
  }

  #installed(): string[] {
    return this.#manifest.packages().filter((entry) => PACKAGE_OF_AN_ASM.test(entry))
  }

  #uninstall(path: string): void {
    const folder = resolve(this.#project, path.replace(/^~(?=\/)/, homedir()))
    // Without the folder, apm deletes only the files that match the hashes in the lockfile, and only with this option.
    this.#apm.run('uninstall', path, ...(existsSync(folder) ? [] : ['--trust-lockfile']))
  }

  #recordedPath(): string {
    if (this.#isInside(this.#project)) return `./${relative(this.#project, PACKAGE)}`
    if (PACKAGE.toLowerCase().split(sep).some((folder) => CACHE_FOLDERS.includes(folder))) {
      throw new UserError(`This asm runs from a temporary cache: ${PACKAGE}. Install asm in a permanent folder first.`)
    }
    return this.#isInside(homedir()) ? `~/${relative(homedir(), PACKAGE)}` : PACKAGE
  }

  #isInside(folder: string): boolean {
    const path = relative(folder, PACKAGE)
    return !path.startsWith('..') && !isAbsolute(path)
  }
}
