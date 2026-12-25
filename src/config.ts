import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'

const SESSION_TYPES = '.agent_sessions/session_types'

/** An error that the user can correct. The CLI prints its message without a stack trace. */
export class UserError extends Error {}

const permissionRule = z.strictObject({
  action: z.string(),
  resource: z.string(),
  effect: z.enum(['allow', 'deny', 'ask']),
})

/** Settings with their own key in session.yml. A second source for them could weaken a rule without a warning. */
const MANAGED_OPENCODE_KEYS = ['model', 'mcp', 'permissions', 'policies', 'instructions', 'plugins']

const opencodeSettings = z.record(z.string(), z.unknown()).superRefine((settings, context) => {
  for (const key of MANAGED_OPENCODE_KEYS.filter((managed) => managed in settings)) {
    context.addIssue({ code: 'custom', path: [key], message: 'the session type manages this setting. Remove it from "opencode".' })
  }
})

const sessionSettings = z.strictObject({
  description: z.string().default(''),
  model: z.string().regex(/^[^/\s#]+\/[^\s#]+$/, 'use the form provider/model'),
  effort: z.string().optional(),
  project_assets: z.enum(['none', 'instructions', 'all']).default('instructions'),
  apm: z.array(z.union([z.string(), z.record(z.string(), z.unknown())])).default([]),
  mcp: z.array(z.union([z.string(), z.record(z.string(), z.unknown())])).default([]),
  permissions: z.array(permissionRule).default([]),
  setup: z.array(z.string()).default([]),
  guardrails: z.array(z.string()).default([]),
  /** More OpenCode settings, for example a custom provider. */
  opencode: opencodeSettings.default({}),
})

export interface PermissionRule {
  action: string
  resource: string
  effect: PermissionEffect
}

export type PermissionEffect = 'allow' | 'deny' | 'ask'

/** A package reference: a short text, or the object form of apm. */
export type PackageReference = string | Record<string, unknown>

/** The content of session.yml. */
export interface SessionSettings {
  description: string
  model: string
  effort?: string
  project_assets: ProjectAssets
  apm: PackageReference[]
  mcp: PackageReference[]
  permissions: PermissionRule[]
  setup: string[]
  guardrails: string[]
  opencode: Record<string, unknown>
}

export type ProjectAssets = 'none' | 'instructions' | 'all'

/** Settings that replace those of a session type. It has no defaults, because a default would replace a value too. */
export const sessionOverrides = z.strictObject(
  Object.fromEntries(Object.entries(sessionSettings.shape).map(([key, schema]) => [key, (schema instanceof z.ZodDefault ? schema.unwrap() : schema).optional()])),
) as unknown as z.ZodType<SessionOverrides>

/** A path outside the project could replace a file that is not a part of the worktree. */
const projectPath = z.string().refine((path) => path !== '' && !isAbsolute(path) && !path.split(/[\\/]/).includes('..'), 'use a path inside the project')

const worktreeSettings = z.strictObject({
  /** The folder of the worktrees, from the project folder. The default is <project>-worktrees, next to the project. */
  folder: z.string().optional(),
  link: z.array(projectPath).default([]),
  copy: z.array(projectPath).default([]),
  /** Commands that run in each new worktree. */
  run: z.array(z.string()).default([]),
  /** Commands that run only with --no-link, for example "npm ci". Through a link, they would change the first project. */
  install: z.array(z.string()).default([]),
})

const projectConfig = z.strictObject({
  /** Commands of external tools. A guardrail command uses them as {name}. */
  tools: z.record(z.string(), z.string()).default({}),
  worktree: worktreeSettings.prefault({}),
})

/** The content of .agent_sessions/config.yml. */
export interface ProjectConfig {
  tools: Record<string, string>
  worktree: WorktreeSettings
}

export interface WorktreeSettings {
  folder?: string
  link: string[]
  copy: string[]
  run: string[]
  install: string[]
}

export type SessionOverrides = Partial<SessionSettings>

export interface SessionType extends SessionSettings {
  readonly name: string
  /** Relative package paths in the file start from this folder. */
  readonly folder: string
}

/** Finds the closest folder, from `start` to the root, that contains session types. */
export function findProject(start: string): string {
  let folder = resolve(start)
  while (!existsSync(join(folder, SESSION_TYPES))) {
    const parent = dirname(folder)
    if (parent === folder) throw new UserError(`No folder ${SESSION_TYPES} in ${start} or in a folder above it.`)
    folder = parent
  }
  return folder
}

export function loadProjectConfig(project: string): ProjectConfig {
  const file = join(project, '.agent_sessions/config.yml')
  return existsSync(file) ? readYaml(file, projectConfig) : projectConfig.parse({})
}

export function listSessionTypes(project: string): SessionType[] {
  return sessionTypeNames(project).map((name) => loadSessionType(project, name))
}

export function loadSessionType(project: string, name: string): SessionType {
  const names = sessionTypeNames(project)
  if (!names.includes(name)) {
    throw new UserError(`The session type "${name}" does not exist. Available: ${names.join(', ') || 'none'}.`)
  }
  const folder = join(project, SESSION_TYPES, name)
  return { ...readYaml(join(folder, 'session.yml'), sessionSettings), name, folder }
}

/** Each key in the overrides file replaces the full value of that key. */
export function applyOverrides(sessionType: SessionType, file: string): SessionType {
  return { ...sessionType, ...readYaml(file, sessionOverrides) }
}

function sessionTypeNames(project: string): string[] {
  return readdirSync(join(project, SESSION_TYPES))
    .filter((name) => existsSync(join(project, SESSION_TYPES, name, 'session.yml')))
    .sort()
}

export function readYaml<Schema extends z.ZodType>(file: string, schema: Schema): z.infer<Schema> {
  const result = schema.safeParse(parseYaml(file) ?? {})
  if (!result.success) throw new UserError(`${file} is not valid:\n${result.error.issues.map(describeIssue).join('\n')}`)
  return result.data
}

function describeIssue({ path, message }: z.core.$ZodIssue): string {
  return path.length > 0 ? `  ${path.join('.')}: ${message}` : `  ${message}`
}

function parseYaml(file: string): unknown {
  try {
    return parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new UserError(`Cannot read ${file}: ${error instanceof Error ? error.message : error}`, { cause: error })
  }
}
