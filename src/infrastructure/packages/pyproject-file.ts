import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { UserError } from '../../domain/user-error.ts'

/** Python 3.11 and later can read TOML. For an older Python, pip contains the same code. No single quote is permitted. */
const READ_TOML = `
import json, sys
try:
    import tomllib
except ImportError:
    from pip._vendor import tomli as tomllib
json.dump(tomllib.loads(sys.stdin.buffer.read().decode()), sys.stdout, default=str)
`

const TABLE = /^[ \t]*\[[ \t]*dependency-groups[ \t]*\].*$/m
const NEXT_TABLE = /^[ \t]*\[/m
/** The array can have more than one line, comments, and texts that contain "]". */
const GROUP = /^[ \t]*guardrails[ \t]*=[ \t]*\[(?:[^\]"'#]|"[^"\n]*"|'[^'\n]*'|#.*)*\]/m

const packageList = z.array(z.string())

/** The parts of the file that list packages. A group can also contain tables, for example {include-group = "test"}. */
const pyproject = z.looseObject({
  project: z.looseObject({ dependencies: packageList.default([]), 'optional-dependencies': z.record(z.string(), packageList).default({}) }).prefault({}),
  'dependency-groups': z.record(z.string(), z.array(z.unknown())).default({}),
})

type Pyproject = z.infer<typeof pyproject>

/** The dependency group "guardrails" in pyproject.toml. All other lines stay the same. */
export class PyprojectFile {
  readonly #path: string
  readonly #project: string
  readonly #python: string

  constructor(project: string, python: string) {
    this.#path = join(project, 'pyproject.toml')
    this.#project = project
    this.#python = python
  }

  /** The name without a version, for example "pytest-cov" for "Pytest_Cov[toml]>=5". pip treats the spellings as one package. */
  static nameOf(requirement: string): string {
    const name = /^[\w.-]+/.exec(requirement.trim())?.[0] ?? requirement
    return name.toLowerCase().replace(/[-_.]+/g, '-')
  }

  /** The packages that the tool added. */
  guardrailGroup(): string[] {
    const text = this.#text()
    // Without this word, the file has no group, and Python does not have to read it.
    if (!text.includes('guardrails')) return []
    const group = packageList.safeParse(this.#lists(text)['dependency-groups'].guardrails ?? [])
    if (!group.success) throw new UserError(`${this.#path}: the group "guardrails" belongs to this tool, and it can contain only packages.`)
    return group.data
  }

  /** True when the project lists the package in a different place. */
  listsItself(name: string): boolean {
    const { project, 'dependency-groups': { guardrails, ...groups } } = this.#lists(this.#text())
    const lists = [project.dependencies, ...Object.values(project['optional-dependencies']), ...Object.values(groups)]
    return lists.flat().some((entry) => typeof entry === 'string' && PyprojectFile.nameOf(entry) === name)
  }

  /** Changes one line. It reads the new text as TOML first, and does not write it when another value is different. */
  writeGroup(packages: string[]): void {
    const line = `guardrails = [${packages.map((name) => JSON.stringify(name)).join(', ')}]`
    const text = this.#text()
    const changed = PyprojectFile.#insert(text, line)
    if (!this.#changesOnlyGroup(text, changed, packages)) {
      throw new UserError(`The tool cannot change ${this.#path} safely, so the file stays as it was. Write this group yourself:\n\n[dependency-groups]\n${line}`)
    }
    writeFileSync(this.#path, changed)
    console.error(`Wrote  ${this.#path}: ${line}\nCommit this file, so that your colleagues get the same packages.`)
  }

  static #insert(text: string, line: string): string {
    const end = text.includes('\r\n') ? '\r\n' : '\n'
    const header = TABLE.exec(text)
    if (!header) {
      const start = text === '' ? '' : text.endsWith('\n') ? text + end : text + end + end
      return `${start}[dependency-groups]${end}${line}${end}`
    }
    const tableStart = header.index + header[0].length
    const rest = text.slice(tableStart)
    const length = rest.search(NEXT_TABLE)
    const table = length < 0 ? rest : rest.slice(0, length)
    // The replacement is a function, because "$" has a meaning in a text.
    const changed = GROUP.test(table) ? table.replace(GROUP, () => line) : end + line + table
    return text.slice(0, tableStart) + changed + rest.slice(table.length)
  }

  #changesOnlyGroup(before: string, after: string, packages: string[]): boolean {
    const [old, changed] = [this.#read(before), this.#read(after)]
    if (!old || !changed) return false
    return isDeepStrictEqual(changed, { ...old, 'dependency-groups': { ...(old['dependency-groups'] as object | undefined), guardrails: packages } })
  }

  #text(): string {
    return existsSync(this.#path) ? readFileSync(this.#path, 'utf8') : ''
  }

  #lists(text: string): Pyproject {
    const file = pyproject.safeParse(this.#read(text))
    if (!file.success) throw new UserError(`${this.#path} is not valid, or "${this.#python}" cannot read it.`)
    return file.data
  }

  /** The values of the file, or nothing when the text is not valid. */
  #read(text: string): Record<string, unknown> | undefined {
    if (text.trim() === '') return {}
    const { status, stdout } = spawnSync(`${this.#python} -c '${READ_TOML}'`, { cwd: this.#project, shell: true, encoding: 'utf8', input: text })
    return status === 0 ? JSON.parse(stdout) as Record<string, unknown> : undefined
  }
}
