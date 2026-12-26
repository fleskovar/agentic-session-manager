import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { GuardrailChanges, GuardrailDefinition, GuardrailDependencies } from '../../domain/guardrail.ts'
import { UserError } from '../../domain/user-error.ts'
import { NpmPackages } from '../packages/npm-packages.ts'
import { PyprojectFile } from '../packages/pyproject-file.ts'
import { readYaml } from '../settings.ts'
import { BUILT_IN } from './registry.ts'

const GUARDRAILS = '.agent_sessions/guardrails'

const hook = z.enum(['start', 'stop', 'before-tool', 'after-tool'])

const guardrailFile = z.strictObject({
  description: z.string().default(''),
  use: z.string().refine((use) => use in BUILT_IN || use.startsWith('./'), {
    error: `use a built-in guardrail (${Object.keys(BUILT_IN).join(', ')}) or a TypeScript file, for example ./guardrail.ts`,
  }),
  on: z.union([hook.transform((name) => [name]), z.array(hook).min(1)]).optional(),
  only_tools: z.array(z.string()).optional(),
  max_blocks: z.number().int().min(0).default(3),
  options: z.record(z.string(), z.unknown()).default({}),
  dependencies: z.strictObject({ python: z.array(z.string()).default([]), npm: z.array(z.string()).default([]) }).prefault({}),
})

export function guardrailNames(project: string): string[] {
  const folder = join(project, GUARDRAILS)
  if (!existsSync(folder)) return []
  return readdirSync(folder).filter((name) => existsSync(join(folder, name, 'guardrail.yml'))).sort()
}

export function loadGuardrails(project: string, names: readonly string[]): GuardrailDefinition[] {
  requireNames(names, guardrailNames(project), 'guardrail')
  return [...new Set(names)].map((name) => loadGuardrail(project, name))
}

/** The guardrails of one session. A name that has no effect is probably a typing error, so it stops the start. */
export function selectGuardrails(names: readonly string[], { enable, disable }: GuardrailChanges): string[] {
  const enabled = [...new Set([...names, ...enable])]
  requireNames(disable, enabled, 'guardrail of this session')
  return enabled.filter((name) => !disable.includes(name))
}

function requireNames(names: readonly string[], available: readonly string[], kind: string): void {
  for (const name of names) {
    if (!available.includes(name)) throw new UserError(`"${name}" is not a ${kind}. Available: ${available.join(', ') || 'none'}.`)
  }
}

function loadGuardrail(project: string, name: string): GuardrailDefinition {
  const folder = join(project, GUARDRAILS, name)
  const file = join(folder, 'guardrail.yml')
  const { description, use, on, only_tools, max_blocks, options, dependencies } = readYaml(file, guardrailFile)
  const builtIn = BUILT_IN[use]
  if (builtIn?.hooks && on) throw new UserError(`${file} is not valid:\n  on: "${use}" selects its hooks itself. Remove this key.`)
  if (use === 'command' && on?.includes('start')) throw new UserError(`${file} is not valid:\n  on: "command" does not support "start". Use "setup" in the session type.`)

  const checkedOptions = builtIn ? builtIn.options.safeParse(options) : undefined
  if (checkedOptions && !checkedOptions.success) {
    throw new UserError(`${file} is not valid:\n${checkedOptions.error.issues.map(({ path, message }) => `  ${['options', ...path].join('.')}: ${message}`).join('\n')}`)
  }
  const source = builtIn ? use : resolve(folder, use)
  if (!builtIn && !existsSync(source)) throw new UserError(`${file} is not valid:\n  use: ${source} does not exist.`)
  return { name, description, use: source, hooks: builtIn?.hooks ?? on ?? ['stop'], onlyTools: only_tools, maxBlocks: max_blocks, options, dependencies: builtIn ? addDependencies(dependencies, builtIn.dependencies(options)) : dependencies }
}

/** The entry of the file has priority over the built-in entry for the same package, for example "pytest>=8" over "pytest". */
function addDependencies(own: GuardrailDependencies, builtIn: GuardrailDependencies): GuardrailDependencies {
  const add = (entries: string[], others: string[], nameOf: (requirement: string) => string) => {
    const names = entries.map(nameOf)
    return [...entries, ...others.filter((entry) => !names.includes(nameOf(entry)))]
  }
  return { python: add(own.python, builtIn.python, PyprojectFile.nameOf), npm: add(own.npm, builtIn.npm, NpmPackages.nameOf) }
}
