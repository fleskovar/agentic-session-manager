import { UserError } from '../../domain/user-error.ts'
import { PackageManager, type MissingPackage } from './package-manager.ts'
import { PyprojectFile } from './pyproject-file.ts'

/**
 * Prints the missing packages of a JSON list. pip contains the official code that compares versions. An environment
 * without pip and without "packaging" compares only the names. This text cannot contain a single quote.
 */
const FIND_MISSING = `
import json, re, sys
from importlib.metadata import PackageNotFoundError, version
try:
    from packaging.requirements import Requirement
except ImportError:
    try:
        from pip._vendor.packaging.requirements import Requirement
    except ImportError:
        Requirement = None
missing = []
for text in json.load(sys.stdin):
    requirement = Requirement(text) if Requirement else None
    if requirement and requirement.marker and not requirement.marker.evaluate():
        continue
    try:
        installed = version(re.match(r"[\\w.-]+", text)[0])
    except PackageNotFoundError:
        missing.append({"requirement": text})
        continue
    if requirement and not requirement.specifier.contains(installed, prereleases=True):
        missing.append({"requirement": text, "installed": installed})
json.dump(missing, sys.stdout)
`

/** The packages of the Python environment in "tools.python". The dependency group in pyproject.toml is the record. */
export class PythonPackages extends PackageManager {
  readonly language = 'python'
  readonly #python: string
  readonly #isConfigured: boolean
  readonly #file: PyprojectFile

  /** Without a configured Python, the tool can check the packages of the active environment, but it does not change them. */
  constructor(project: string, python?: string) {
    super(project)
    this.#python = python ?? 'python'
    this.#isConfigured = python !== undefined
    this.#file = new PyprojectFile(project, this.#python)
  }

  missing(wanted: string[]): MissingPackage[] {
    const { status, stdout, stderr } = this.read(`${this.#python} -c '${FIND_MISSING}'`, JSON.stringify(wanted))
    const missing = status === 0 ? JSON.parse(stdout) as MissingPackage[] : undefined
    if (missing?.length !== 0 && !this.#isConfigured) {
      throw new UserError(`The guardrails need these Python packages: ${wanted.join(', ')}. Set "tools.python" in .agent_sessions/config.yml, for example .venv/bin/python. Without it, the packages could go into the Python of the system.`)
    }
    if (!missing) throw new UserError(`"${this.#python}" cannot read its packages. Look at "tools.python" in .agent_sessions/config.yml.\n${stderr}`)
    return missing
  }

  install(requirements: string[]): void {
    // This also reads the file, so a mistake in it stops the installation before pip runs.
    const added = requirements.filter((requirement) => !this.#file.listsItself(PyprojectFile.nameOf(requirement)))
    const group = this.#file.guardrailGroup()
    this.#requirePip()
    this.change(`${this.#python} -m pip install`, requirements)
    const names = added.map(PyprojectFile.nameOf)
    const isNew = added.some((requirement) => !group.includes(requirement))
    if (isNew) this.#file.writeGroup([...group.filter((entry) => !names.includes(PyprojectFile.nameOf(entry))), ...added])
  }

  unused(needed: string[]): string[] {
    const names = needed.map(PyprojectFile.nameOf)
    return this.#file.guardrailGroup().map(PyprojectFile.nameOf).filter((name) => !names.includes(name))
  }

  uninstall(names: string[]): void {
    const own = names.filter((name) => !this.#file.listsItself(name))
    if (own.length > 0) {
      this.#requirePip()
      this.change(`${this.#python} -m pip uninstall --yes`, own)
    }
    this.#file.writeGroup(this.#file.guardrailGroup().filter((entry) => !names.includes(PyprojectFile.nameOf(entry))))
  }

  /** An environment of uv often has no pip. */
  #requirePip(): void {
    const { status } = this.read(`${this.#python} -m pip --version`)
    if (status !== 0) throw new UserError(`"${this.#python}" has no pip, and this tool changes packages only with pip. Change the packages with the tool that made this environment.`)
  }
}
