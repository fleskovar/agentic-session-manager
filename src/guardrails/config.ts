import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { readYaml, UserError } from '../config.ts'
import type { GuardrailSettings, Hook } from './types.ts'

const GUARDRAILS = '.agent_sessions/guardrails'

const seconds = z.number().positive()

const numberPattern = z.string().refine(isPatternWithGroup, 'use a regular expression with one group that contains the number')

interface BuiltInGuardrail {
  options: z.ZodType<Record<string, unknown>>
  hooks?: Hook[]
}

/** The options of each built-in guardrail, and the hooks that it needs. Without hooks, the user selects them with "on". */
const BUILT_IN: Record<string, BuiltInGuardrail> = {
  command: { options: z.strictObject({ run: z.string(), fix: z.string().optional(), timeout: seconds.optional() }) },
  'protected-files': {
    options: z.strictObject({ files: z.array(z.string()).min(1), new_files: z.enum(['allow', 'delete']).optional() }),
    hooks: ['start', 'after-tool', 'stop'],
  },
  'coverage-floor': {
    options: z.strictObject({ run: z.string(), pattern: numberPattern.optional(), max_decrease: z.number().min(0).max(100).optional(), timeout: seconds.optional() }),
    hooks: ['start', 'stop'],
  },
  'progressive-tests': {
    options: z.strictObject({ language: z.enum(['python', 'csharp']), args: z.string().optional(), timeout: seconds.optional(), test_projects: z.array(z.string()).optional() }),
    hooks: ['start', 'stop'],
  },
  cdec: {
    options: z.strictObject({
      rules: z.array(z.string()).optional(),
      duplicates: z.strictObject({ threshold: z.number().min(0).max(1), min_tokens: z.number().int().min(0), source: z.string().optional() }).optional(),
      timeout: seconds.optional(),
    }),
    hooks: ['start', 'stop'],
  },
}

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

function isPatternWithGroup(pattern: string): boolean {
  try {
    // The empty alternative always matches, so the result shows the number of groups.
    return new RegExp(`${pattern}|`).exec('')?.length === 2
  } catch {
    return false
  }
}

export interface GuardrailDefinition extends GuardrailSettings {
  description: string
  dependencies: GuardrailDependencies
}

/** The packages that a guardrail needs. */
export interface GuardrailDependencies {
  python: string[]
  npm: string[]
}

export function guardrailNames(project: string): string[] {
  const folder = join(project, GUARDRAILS)
  if (!existsSync(folder)) return []
  return readdirSync(folder).filter((name) => existsSync(join(folder, name, 'guardrail.yml'))).sort()
}

export function loadGuardrails(project: string, names: readonly string[]): GuardrailDefinition[] {
  requireNames(names, guardrailNames(project), 'guardrail')
  return [...new Set(names)].map((name) => loadGuardrail(project, name))
}

export interface GuardrailChanges {
  enable: readonly string[]
  disable: readonly string[]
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
  return { name, description, use: source, hooks: builtIn?.hooks ?? on ?? ['stop'], onlyTools: only_tools, maxBlocks: max_blocks, options, dependencies }
}
