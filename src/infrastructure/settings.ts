import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { AUTONOMIES, PERMISSION_MODES, type ControlSettings } from '../domain/control.ts'
import { ModelAliases } from '../domain/model-aliases.ts'
import type { ProjectConfig } from '../domain/project.ts'
import type { SessionOverrides, SessionType } from '../domain/session.ts'
import { SessionReference } from '../domain/session-reference.ts'
import { UserError } from '../domain/user-error.ts'
import { duration } from './duration.ts'

const SETTINGS = '.asm'
const SESSION_TYPES = `${SETTINGS}/session_types`
/** The settings folder of the earlier version, when the command was "agent". */
const OLD_SETTINGS = '.agent_sessions'
const SESSION_FILE_END = '.session.yml'

const permissionRule = z.strictObject({
  action: z.string(),
  resource: z.string(),
  effect: z.enum(['allow', 'deny', 'ask']),
})

/** Settings with their own key in the file of the session type. A second source for them could weaken a rule without a warning. */
const MANAGED_OPENCODE_KEYS = ['model', 'mcp', 'permissions', 'policies', 'instructions', 'plugins']

const ALIAS = /^[\w-]+$/
const MODEL = /^[^/\s#]+\/[^\s#]+$/
const MODEL_WITH_EFFORT = /^[^/\s#]+\/[^\s#]+(#[^\s#]+)?$/

const modelOrAlias = z.union([z.string().regex(ALIAS), z.string().regex(MODEL_WITH_EFFORT)], 'use an alias, or the form provider/model or provider/model#effort')

/** `ModelAliases` refuses a name that is not an alias. OpenCode would ignore it, and the sub-agent would use the model of the session. */
const opencodeAgent = z.looseObject({
  model: modelOrAlias.optional(),
  prompt: z.never('OpenCode 2 ignores this key. Use "system".').optional(),
})

const opencodeSettings = z.looseObject({
  agents: z.record(z.string(), opencodeAgent).optional(),
  agent: z.never('OpenCode 2 has a different name for this key. Use "agents".').optional(),
}).superRefine((settings, context) => {
  for (const key of MANAGED_OPENCODE_KEYS.filter((managed) => managed in settings)) {
    context.addIssue({ code: 'custom', path: [key], message: 'the session type manages this setting. Remove it from "opencode".' })
  }
})

/** Claude Code sends each unknown name to the server, and then the request fails. This check finds the probable mistakes earlier. */
const claudeModel = z.string().regex(/^(?!anthropic\/)\S+$/, 'use a model name of Claude Code without a provider, for example claude-haiku-5-5')

const claudeSettings = z.strictObject({
  subagent_model: claudeModel.optional(),
  background_model: claudeModel.regex(/^(?!(haiku|sonnet|opus|fable)$)/, 'use the full name of a model, for example claude-haiku-5-5').optional(),
  guardrail_timeout: duration.prefault('60m'),
})

/** The name is also the name of a folder in the session. */
const guardrailUse = z.strictObject({
  use: z.string(),
  name: z.string().regex(/^\w[\w-]*$/).optional(),
  options: z.record(z.string(), z.unknown()).default({}),
  priority: z.number().int().optional(),
}).transform(({ name, ...entry }) => ({ ...entry, name: name ?? entry.use }))

const autonomy = z.enum(AUTONOMIES)
const permissionMode = z.enum(PERMISSION_MODES)

/** The keys of a worker file, of a squad and of its agents. Without a key, the session type decides. */
export const controlSettings = z.strictObject({ autonomy: autonomy.optional(), permission_mode: permissionMode.optional() })

export const boardPath = z.string().min(1)

/** The keys that a flavor can have. */
const sessionLayer = z.strictObject({
  description: z.string().default(''),
  instructions: z.string().optional(),
  apm: z.array(z.union([z.string(), z.record(z.string(), z.unknown())])).default([]),
  apm_commands: z.array(z.string().min(1)).default([]),
  mcp: z.array(z.union([z.string(), z.record(z.string(), z.unknown())])).default([]),
  permissions: z.array(permissionRule).default([]),
  setup: z.array(z.string()).default([]),
  guardrails: z.array(z.union([z.string(), guardrailUse], 'write the name of a guardrail, or an entry with the key "use". Its "name" has only letters, digits, "-" and "_". Its "priority" is a whole number')).default([]),
})

const sessionSettings = sessionLayer.extend({
  model: z.union([z.string().regex(ALIAS), z.string().regex(MODEL)], 'use an alias, or the form provider/model'),
  effort: z.string().optional(),
  project_assets: z.enum(['none', 'instructions', 'all']).default('instructions'),
  autonomy: autonomy.default('ask'),
  permission_mode: permissionMode.default('allow_all'),
  /** More OpenCode settings, for example a custom provider. */
  opencode: opencodeSettings.default({}),
  claude: claudeSettings.default(() => claudeSettings.parse({})),
  board: boardPath.optional(),
})

/** The name is a part of a session reference and of a worker file name. */
const flavorName = z.string().regex(/^[\w-]+$/, 'use only letters, digits, "-" and "_" in the name of a flavor')

const sessionFile = sessionSettings.extend({ flavors: z.record(flavorName, sessionLayer).default({}) })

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
  synopsis_model: modelOrAlias.optional(),
  approval_model: modelOrAlias.optional(),
})

/** An alias cannot name a different alias: its value must be a model. */
const modelsFile = z.record(
  z.string().regex(ALIAS, 'use only letters, digits, "-" and "_" in an alias'),
  z.string().regex(MODEL_WITH_EFFORT, 'use the form provider/model or provider/model#effort'),
)

/** Finds the closest folder, from `start` to the root, that contains session types. */
export function findProject(start: string): string {
  const project = lookForProject(start)
  if (!project) throw new UserError(`No folder ${SESSION_TYPES} in ${start} or in a folder above it.`)
  return project
}

/** As findProject, but a project without settings gives nothing. Settings with the old name stop the command. */
export function lookForProject(start: string): string | undefined {
  let folder = resolve(start)
  while (!existsSync(join(folder, SESSION_TYPES))) {
    requireNewName(folder)
    const parent = dirname(folder)
    if (parent === folder) return undefined
    folder = parent
  }
  return folder
}

/** Without this message, a command could create a second settings folder and ignore the first one. */
function requireNewName(folder: string): void {
  const old = join(folder, OLD_SETTINGS)
  if (!existsSync(join(old, 'session_types'))) return
  throw new UserError(`The command "agent" is now "asm", and the settings folder ${OLD_SETTINGS} is now ${SETTINGS}. Move the folder:\n  mv -n "${old}" "${join(folder, SETTINGS)}"`)
}

export function loadProjectConfig(project: string): ProjectConfig {
  const file = join(project, SETTINGS, 'config.yml')
  return existsSync(file) ? loadModelAliases(project).applyToProject(readYaml(file, projectConfig), file) : projectConfig.parse({})
}

export function loadModelAliases(project: string): ModelAliases {
  const file = join(project, SETTINGS, 'models.yml')
  return new ModelAliases(existsSync(file) ? readYaml(file, modelsFile) : {})
}

export function listSessionTypes(project: string): SessionType[] {
  return sessionTypeNames(project).map((name) => loadSessionType(project, name))
}

/** `text` is the name of a session type, or a name with flavors, for example "developer+python". */
export function loadSessionType(project: string, text: string): SessionType {
  const reference = new SessionReference(text)
  const name = reference.type
  const names = sessionTypeNames(project)
  if (!names.includes(name)) {
    throw new UserError(`The session type "${name}" does not exist. Available: ${names.join(', ') || 'none'}.`)
  }
  const folder = join(project, SESSION_TYPES)
  const file = join(folder, `${name}${SESSION_FILE_END}`)
  const settings = loadModelAliases(project).applyTo(readYaml(file, sessionFile), file)
  const { synopsis_model: synopsisModel, approval_model: approvalModel } = loadProjectConfig(project)
  return reference.addFlavors({ ...settings, name, folder, reference, synopsisModel, approvalModel })
}

/** Each key in the overrides file replaces the full value of that key. */
export function applyOverrides(sessionType: SessionType, file: string): SessionType {
  const aliases = loadModelAliases(findProject(sessionType.folder))
  return { ...sessionType, ...aliases.applyTo(readYaml(file, sessionOverrides), file) }
}

/** Checks the options of the command line that have the name of a control setting. */
export function parseControl(options: Record<string, unknown>): ControlSettings {
  const result = controlSettings.safeParse(options)
  if (!result.success) throw new UserError(`An option is not valid:\n${result.error.issues.map(describeIssue).join('\n')}`)
  return result.data
}

function sessionTypeNames(project: string): string[] {
  const folder = join(project, SESSION_TYPES)
  if (!existsSync(folder)) return []
  const entries = readdirSync(folder)
  requireNewLayout(folder, entries)
  return entries
    .filter((name) => name.endsWith(SESSION_FILE_END))
    .map((name) => name.slice(0, -SESSION_FILE_END.length))
    .sort()
}

/** An earlier version used a folder for each session type. Without this message, those types would only be absent. */
function requireNewLayout(folder: string, entries: string[]): void {
  const oldTypes = entries.filter((name) => existsSync(join(folder, name, 'session.yml')))
  if (oldTypes.length === 0) return
  const commands = oldTypes.map((name) => `  mv -n "${join(folder, name, 'session.yml')}" "${join(folder, name)}${SESSION_FILE_END}"`)
  throw new UserError(`Each session type is now one file with the name <name>${SESSION_FILE_END}. Move these files:\n${commands.join('\n')}\nA relative path in "apm" now starts from ${SESSION_TYPES}.`)
}

export function readYaml<Schema extends z.ZodType>(file: string, schema: Schema): z.infer<Schema> {
  const result = schema.safeParse(parseYaml(file) ?? {})
  if (!result.success) throw new UserError(`${file} is not valid:\n${result.error.issues.map(describeIssue).join('\n')}`)
  return result.data
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const { path } = issue
  // For a key, the outer message does not give the reason.
  const message = (issue.code === 'invalid_key' && issue.issues[0]?.message) || issue.message
  return path.length > 0 ? `  ${path.join('.')}: ${message}` : `  ${message}`
}

function parseYaml(file: string): unknown {
  try {
    return parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new UserError(`Cannot read ${file}: ${error instanceof Error ? error.message : error}`, { cause: error })
  }
}
