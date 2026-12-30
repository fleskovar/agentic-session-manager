import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { PROTECTED_FILES, type GuardrailChanges, type GuardrailDefinition, type GuardrailDependencies, type GuardrailReference, type GuardrailUse } from '../../domain/guardrail.ts'
import { UserError } from '../../domain/user-error.ts'
import { NpmPackages } from '../packages/npm-packages.ts'
import { PyprojectFile } from '../packages/pyproject-file.ts'
import { listSessionTypes, readYaml } from '../settings.ts'
import { BUILT_IN } from './registry.ts'

const GUARDRAILS = '.asm/guardrails'
const BUILT_IN_NAMES = Object.keys(BUILT_IN).join(', ')

/** Without this message, an earlier file would only have an unknown name. */
const SPLIT_CHECK = 'progressive-tests'
const SPLIT_MESSAGE = `"${SPLIT_CHECK}" is now two checks. Use "python-tests" or "csharp-tests", and remove the option "language".`

const hook = z.enum(['start', 'stop', 'before-tool', 'after-tool'])

const guardrailFile = z.strictObject({
  description: z.string().default(''),
  use: z.string().refine((use) => use in BUILT_IN || use.startsWith('./'), {
    error: ({ input }) => input === SPLIT_CHECK ? SPLIT_MESSAGE : `use a built-in guardrail (${BUILT_IN_NAMES}) or a TypeScript file, for example ./guardrail.ts`,
  }),
  on: z.union([hook.transform((name) => [name]), z.array(hook).min(1)]).optional(),
  only_tools: z.array(z.string()).optional(),
  max_blocks: z.number().int().min(0).default(3),
  priority: z.number().int().optional(),
  options: z.record(z.string(), z.unknown()).default({}),
  dependencies: z.strictObject({ python: z.array(z.string()).default([]), npm: z.array(z.string()).default([]) }).prefault({}),
})

/** The guardrails that a project can use: the folders of the project and the built-in checks. */
export class GuardrailCatalog {
  readonly #project: string

  constructor(project: string) {
    this.#project = project
  }

  /** The guardrails with a folder in the project. */
  names(): string[] {
    const folder = join(this.#project, GUARDRAILS)
    if (!existsSync(folder)) return []
    return readdirSync(folder).filter((name) => existsSync(join(folder, name, 'guardrail.yml'))).sort()
  }

  /** Reads the guardrails of one list. A base and a flavor can contain the same entry, and it counts one time. */
  load(references: readonly GuardrailReference[]): GuardrailDefinition[] {
    const uses = new Map<string, GuardrailUse>()
    for (const use of references.map(GuardrailCatalog.toUse)) {
      const earlier = uses.get(use.name)
      if (earlier && !isDeepStrictEqual(earlier, use)) {
        throw new UserError(`Two different entries in "guardrails" have the name "${use.name}". Give each entry its own "name".`)
      }
      uses.set(use.name, use)
    }
    return [...uses.values()].map((use) => this.#read(use))
  }

  /** The guardrails of all folders, session types and flavors. */
  loadAll(): GuardrailDefinition[] {
    const layers = listSessionTypes(this.#project).flatMap((sessionType) => [sessionType, ...Object.values(sessionType.flavors)])
    return [this.names(), ...layers.map(({ guardrails }) => guardrails)].flatMap((references) => this.load(references))
  }

  /** The guardrails of one session. A name that has no effect is probably a typing error, so it stops the start. */
  static select(references: readonly GuardrailReference[], { enable, disable }: GuardrailChanges): GuardrailReference[] {
    const nameOf = (reference: GuardrailReference) => GuardrailCatalog.toUse(reference).name
    const present = references.map(nameOf)
    const enabled = [...references, ...enable.filter((name) => !present.includes(name))]
    const available = enabled.map(nameOf)
    const unknown = disable.find((name) => !available.includes(name))
    if (unknown !== undefined) throw new UserError(`"${unknown}" is not a guardrail of this session. Available: ${available.join(', ') || 'none'}.`)
    return enabled.filter((reference) => !disable.includes(nameOf(reference)))
  }

  /** The guardrails with a folder in the project that none of these entries uses. */
  unused(references: readonly GuardrailReference[]): string[] {
    const used = this.#usesOf(references)
    return this.names().filter((name) => !used.includes(name))
  }

  /** The folders in the project that these entries use. A built-in check can work without one. */
  folders(references: readonly GuardrailReference[]): string[] {
    const used = this.#usesOf(references)
    return this.names().filter((name) => used.includes(name)).map((name) => join(this.#project, GUARDRAILS, name))
  }

  static toUse(reference: GuardrailReference): GuardrailUse {
    return typeof reference === 'string' ? { use: reference, name: reference, options: {} } : reference
  }

  #usesOf(references: readonly GuardrailReference[]): string[] {
    return references.map((reference) => GuardrailCatalog.toUse(reference).use)
  }

  #read({ use, ...entry }: GuardrailUse): GuardrailDefinition {
    const settings = this.names().includes(use) ? this.#readFile(use) : this.#builtIn(use)
    const definition = { ...settings, ...entry, options: { ...settings.options, ...entry.options } }
    const { name } = definition
    if (definition.use === PROTECTED_FILES && definition.priority !== undefined) {
      throw new UserError(`The guardrail "${name}" uses "${PROTECTED_FILES}", which always runs first. Remove its key "priority".`)
    }
    const builtIn = BUILT_IN[definition.use]
    if (!builtIn) return definition
    this.#checkOptions(definition, `The guardrail "${name}"`)
    return { ...definition, dependencies: this.#addDependencies(definition.dependencies, builtIn.dependencies(definition.options)) }
  }

  /** A built-in check without a folder in the project. */
  #builtIn(use: string): GuardrailDefinition {
    if (use === SPLIT_CHECK) throw new UserError(SPLIT_MESSAGE)
    const builtIn = BUILT_IN[use]
    if (!builtIn) throw new UserError(`"${use}" is not a guardrail. Available: ${this.names().join(', ') || 'none'}. Built-in checks: ${BUILT_IN_NAMES}.`)
    const { max_blocks, options, dependencies } = guardrailFile.parse({ use })
    return { name: use, description: builtIn.options.description ?? '', use, hooks: builtIn.hooks ?? ['stop'], maxBlocks: max_blocks, options, dependencies }
  }

  #readFile(name: string): GuardrailDefinition {
    const folder = join(this.#project, GUARDRAILS, name)
    const file = join(folder, 'guardrail.yml')
    const { description, use, on, only_tools, max_blocks, options, dependencies, ...order } = readYaml(file, guardrailFile)
    const builtIn = BUILT_IN[use]
    if (builtIn?.hooks && on) throw new UserError(`${file} is not valid:\n  on: "${use}" selects its hooks itself. Remove this key.`)
    const source = builtIn ? use : resolve(folder, use)
    if (!builtIn && !existsSync(source)) throw new UserError(`${file} is not valid:\n  use: ${source} does not exist.`)
    const definition = { name, description, use: source, hooks: builtIn?.hooks ?? on ?? ['stop'], onlyTools: only_tools, maxBlocks: max_blocks, options, dependencies, ...order }
    // The commands for the packages read the file without an entry, so its own options must be complete.
    this.#checkOptions(definition, file)
    return definition
  }

  #checkOptions({ use, options }: GuardrailDefinition, source: string): void {
    const result = BUILT_IN[use]?.options.safeParse(options)
    if (!result?.error) return
    throw new UserError(`${source} is not valid:\n${result.error.issues.map(({ path, message }) => `  ${['options', ...path].join('.')}: ${message}`).join('\n')}`)
  }

  /** The entry of the file has priority over the built-in entry for the same package, for example "pytest>=8" over "pytest". */
  #addDependencies(own: GuardrailDependencies, builtIn: GuardrailDependencies): GuardrailDependencies {
    const add = (entries: string[], others: string[], nameOf: (requirement: string) => string) => {
      const names = entries.map(nameOf)
      return [...entries, ...others.filter((entry) => !names.includes(nameOf(entry)))]
    }
    return { python: add(own.python, builtIn.python, PyprojectFile.nameOf), npm: add(own.npm, builtIn.npm, NpmPackages.nameOf) }
  }
}
