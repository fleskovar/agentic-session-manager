import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { stringify } from 'yaml'
import type { EngineOutcome, GuardrailFailure, GuardrailSettings } from '../domain/guardrail.ts'
import type { PackageReference, PermissionRule, SessionResult, SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import { readActivity, totalUsage } from '../infrastructure/opencode/activity.ts'
import { toOpenCodeAgent } from '../infrastructure/opencode/agent-file.ts'
import { prepareDatabase } from '../infrastructure/opencode/database.ts'
import { saveRecord } from '../infrastructure/records.ts'
import { GuardrailEngine, readOutcome } from './guardrail-engine.ts'

/** OpenCode gets this time to stop its processes before the tool kills it. */
const STOP_TIME_MS = 10_000
const PLUGIN_SOURCE = join(import.meta.dirname, '../entry/plugin.ts')

export interface SessionOptions {
  /** The folder where the agent works. */
  project: string
  sessionType: SessionType
  guardrails: GuardrailSettings[]
  tools: Record<string, string>
  /** With a prompt, the agent does one task with no person present. Without it, OpenCode opens its interface. */
  prompt?: string
  keepFolder: boolean
  /** Adds a tool that lets the agent give the task to a different agent or person. */
  canAskForHelp?: boolean
  /** The id of the ticket, for the record of the session. */
  ticket?: string
  /** Stops OpenCode when it aborts. */
  signal?: AbortSignal
}

export async function runSession({ project, sessionType, guardrails, tools, prompt, keepFolder, canAskForHelp = false, ticket, signal }: SessionOptions): Promise<SessionResult> {
  const folder = mkdtempSync(join(tmpdir(), `agent-session-${sessionType.name}-`))
  const start = new Date()
  try {
    const configFolder = createConfigFolder(folder, project, sessionType)
    runSetupCommands(sessionType.setup, project)
    const engineFolder = join(folder, 'guardrails')
    await startGuardrails(engineFolder, { project, canAskForHelp, tools, guardrails })
    writePlugins(configFolder, engineFolder, sessionType)
    await prepareDatabase(openCodePath(), openCodeVersion())
    const exitCode = await startOpenCode({ project, sessionType, prompt, configFolder, signal })
    const outcome = readOutcome(engineFolder)
    const failures = guardrailFailures(outcome, guardrails, { exitCode, isUnattended: prompt !== undefined })
    const activity = readActivity(folder)
    try {
      saveRecord({ start, project, sessionType, ticket, exitCode, failures: failures.map(({ name }) => name), outcome, activity })
    } catch (error) {
      // The result of the agent is more important than its record.
      console.error(`Warning: cannot save the record of the session. ${error instanceof Error ? error.message : error}`)
    }
    return { exitCode, failures, helpRequest: outcome.helpRequest, report: activity.report, cost: totalUsage(activity, 'cost') }
  } finally {
    if (keepFolder) console.error(`Session folder: ${folder}`)
    else rmSync(folder, { recursive: true, force: true })
  }
}

/** Installs the agent package and writes the OpenCode configuration. Returns the folder that OpenCode reads. */
function createConfigFolder(folder: string, project: string, sessionType: SessionType): string {
  const configFolder = join(folder, '.opencode')
  mkdirSync(configFolder)
  installAgentPackage(folder, sessionType)

  // apm writes skills for all harnesses here, but OpenCode reads skills only from its configuration folder.
  const sharedSkills = join(folder, '.agents/skills')
  const skills = join(configFolder, 'skills')
  if (existsSync(sharedSkills)) renameSync(sharedSkills, skills)
  convertAgentFiles(join(configFolder, 'agents'), agentSettings(sessionType))

  const ownInstructions = join(folder, 'session-instructions.md')
  if (sessionType.instructions) writeFileSync(ownInstructions, sessionType.instructions)
  const instructions = [join(folder, 'AGENTS.md'), ...projectInstructions(project, sessionType), ownInstructions].filter(existsSync)
  const config = openCodeConfig(sessionType, { skillIds: fileNames(skills), instructions, mcpServers: installedMcpServers(folder) })
  writeFileSync(join(configFolder, 'opencode.json'), JSON.stringify(config, null, 2))
  return configFolder
}

function installAgentPackage(folder: string, { name, apm, mcp, folder: sessionTypeFolder }: SessionType): void {
  if (apm.length + mcp.length === 0) return
  const dependencies = { apm: apm.map((dependency) => absoluteDependency(dependency, sessionTypeFolder)), mcp }
  writeFileSync(join(folder, 'apm.yml'), stringify({ name, version: '1.0.0', targets: ['opencode'], dependencies }))
  runApm(['install', '--target', 'opencode'], folder)
  // "apm install" does not install instructions for OpenCode. "apm compile" writes them to AGENTS.md.
  if (apm.length > 0) runApm(['compile', '--target', 'opencode'], folder)
}

function absoluteDependency(dependency: PackageReference, base: string): PackageReference {
  if (typeof dependency === 'string') return /^\.\.?\//.test(dependency) ? resolve(base, dependency) : dependency
  // In a git dependency, "path" is a folder in that repository.
  if (typeof dependency.path !== 'string' || 'git' in dependency) return dependency
  return { ...dependency, path: resolve(base, dependency.path) }
}

function runApm(args: string[], folder: string): void {
  const { error, status, stdout, stderr } = spawnSync('apm', args, { cwd: folder, encoding: 'utf8' })
  if (error) throw new UserError(`Cannot run apm: ${error.message}. Install it from https://github.com/microsoft/apm.`)
  if (status !== 0) throw new UserError(`"apm ${args.join(' ')}" failed with exit code ${status}:\n${stdout}${stderr}`)
}

function convertAgentFiles(agentsFolder: string, settings: AgentSettings): void {
  for (const name of fileNames(agentsFolder)) {
    const file = join(agentsFolder, name)
    const { text, unknownTools } = toOpenCodeAgent(readFileSync(file, 'utf8'), settings[basename(name, '.md')]?.model)
    writeFileSync(file, text)
    if (unknownTools.length > 0) console.error(`Warning: ${name} cannot use these tools, because OpenCode has no equivalent: ${unknownTools.join(', ')}`)
  }
}

function fileNames(folder: string): string[] {
  return existsSync(folder) ? readdirSync(folder) : []
}

/** apm writes the OpenCode V1 format, which has no "servers" level and uses "enabled". */
function installedMcpServers(folder: string): Record<string, unknown> {
  const file = join(folder, 'opencode.json')
  if (!existsSync(file)) return {}
  const { mcp = {} } = JSON.parse(readFileSync(file, 'utf8')) as { mcp?: Record<string, Record<string, unknown>> }
  return Object.fromEntries(Object.entries(mcp).map(([name, { enabled, ...server }]) => [name, { ...server, disabled: enabled === false }]))
}

function projectInstructions(project: string, { project_assets }: SessionType): string[] {
  if (project_assets !== 'instructions') return []
  const file = ['AGENTS.md', 'CLAUDE.md'].map((name) => join(project, name)).find(existsSync)
  return file ? [file] : []
}

interface InstalledAssets {
  skillIds: string[]
  instructions: string[]
  mcpServers: Record<string, unknown>
}

function openCodeConfig(sessionType: SessionType, { skillIds, instructions, mcpServers }: InstalledAssets): object {
  const settings = agentSettings(sessionType)
  // The root "model" ignores the variant, so the primary agent needs the full reference.
  const agents: AgentSettings = { ...settings, build: { ...settings.build, model: modelReference(sessionType) } }
  return {
    ...sessionType.opencode,
    model: sessionType.model,
    agents,
    permissions: sessionType.permissions,
    // Without these rules, OpenCode can select a hosted model when the model of the session is not usable.
    policies: [
      ...allowOnly('provider.use', modelProviders(agents)),
      // The isolation settings of OpenCode do not hide the skills in ~/.agents/skills.
      ...(sessionType.project_assets === 'all' ? [] : allowOnly('skill.use', skillIds)),
      ...sessionType.permissions.map(toPolicy),
    ],
    instructions,
    mcp: { servers: mcpServers },
  }
}

/** The settings of each agent in the "opencode" section. `loadSessionType` checks the form of "model". */
type AgentSettings = Record<string, Partial<Pick<SessionType, 'model'>>>

function agentSettings({ opencode }: SessionType): AgentSettings {
  return (opencode.agents ?? {}) as AgentSettings
}

function modelProviders(agents: AgentSettings): string[] {
  const providers = Object.values(agents).flatMap(({ model }) => model?.split('/', 1) ?? [])
  return [...new Set(providers)]
}

/**
 * The permissions of an agent file have priority over the permissions of the session, but no agent can override a
 * policy. An "allow" policy only cancels an earlier "deny" policy, so the order of the rules keeps its meaning.
 */
function toPolicy({ action, resource, effect }: PermissionRule): object {
  return { action: 'tool.use', resource: `${action}:${resource}`, effect: effect === 'deny' ? 'deny' : 'allow' }
}

function allowOnly(action: string, resources: string[]): object[] {
  return [{ action, resource: '*', effect: 'deny' }, ...resources.map((resource) => ({ action, resource, effect: 'allow' }))]
}

function modelReference({ model, effort }: SessionType): string {
  return effort ? `${model}#${effort}` : model
}

export function runSetupCommands(commands: readonly string[], project: string): void {
  for (const command of commands) {
    console.error(`Setup: ${command}`)
    const { status, signal } = spawnSync(command, { cwd: project, shell: true, stdio: ['ignore', 2, 2] })
    if (status !== 0) throw new UserError(`The setup command failed with ${signal ?? `exit code ${status}`}: ${command}`)
  }
}

async function startGuardrails(engineFolder: string, settings: Parameters<typeof GuardrailEngine.start>[1]): Promise<void> {
  try {
    await GuardrailEngine.start(engineFolder, settings)
  } catch (error) {
    throw new UserError(`The guardrails cannot start.\n${error instanceof Error ? error.message : error}`, { cause: error })
  }
}

/** OpenCode loads each file in the folder "plugins" of its configuration folder as a plugin. */
function writePlugins(configFolder: string, engineFolder: string, sessionType: SessionType): void {
  const plugins = join(configFolder, 'plugins')
  mkdirSync(plugins, { recursive: true })
  const source = `import { createPlugin } from ${JSON.stringify(PLUGIN_SOURCE)}\nexport default createPlugin(${JSON.stringify(engineFolder)})\n`
  writeFileSync(join(plugins, 'agent-sessions.ts'), source)

  // A copy of the file could not import the files beside the original. The prefix keeps the plugin of the tool.
  const ownPlugins = join(sessionType.folder, sessionType.name, 'plugins')
  for (const name of fileNames(ownPlugins).filter((file) => /\.[jt]s$/.test(file))) {
    writeFileSync(join(plugins, `session-${name}`), `export { default } from ${JSON.stringify(join(ownPlugins, name))}\n`)
  }
}

interface EndOfSession {
  exitCode: number
  isUnattended: boolean
}

function guardrailFailures({ checked, failures }: EngineOutcome, guardrails: GuardrailSettings[], { exitCode, isUnattended }: EndOfSession): GuardrailFailure[] {
  const hasStopGuardrail = guardrails.some(({ hooks }) => hooks.includes('stop'))
  if (!hasStopGuardrail) return []
  // The hook that starts these guardrails is experimental. If it does not run, the work is not verified.
  if (isUnattended && exitCode === 0 && !checked) return [{ name: 'agent-sessions', reason: 'The session ended, but the guardrails did not check the result.' }]
  return failures
}

interface StartOptions extends Pick<SessionOptions, 'project' | 'sessionType' | 'prompt' | 'signal'> {
  configFolder: string
}

function startOpenCode({ project, sessionType, prompt, configFolder, signal }: StartOptions): Promise<number> {
  // "--auto" allows each tool call that no rule denies, because nobody can answer a question.
  const args = prompt === undefined
    ? ['--standalone']
    : ['run', '--standalone', '--auto', '--model', modelReference(sessionType), '--', prompt]
  const child = spawn(openCodePath(), args, { cwd: project, env: openCodeEnvironment(sessionType, configFolder), stdio: 'inherit' })

  // The terminal sends Ctrl+C to OpenCode too. This process must stay to delete the session folder.
  const ignoreInterrupt = () => {}
  const forwardTermination = () => child.kill('SIGTERM')
  process.on('SIGINT', ignoreInterrupt).on('SIGTERM', forwardTermination)
  let killTimer: NodeJS.Timeout | undefined
  const stop = () => {
    child.kill('SIGTERM')
    killTimer = setTimeout(() => child.kill('SIGKILL'), STOP_TIME_MS)
  }
  if (signal?.aborted) stop()
  signal?.addEventListener('abort', stop, { once: true })
  return new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => resolve(code ?? 1))
  }).finally(() => {
    clearTimeout(killTimer)
    signal?.removeEventListener('abort', stop)
    process.off('SIGINT', ignoreInterrupt).off('SIGTERM', forwardTermination)
  })
}

const OPENCODE_PACKAGE = createRequire(import.meta.url).resolve('@opencode/cli/package.json')

function openCodePath(): string {
  return join(dirname(OPENCODE_PACKAGE), 'bin/opencode.exe')
}

function openCodeVersion(): string {
  return (JSON.parse(readFileSync(OPENCODE_PACKAGE, 'utf8')) as { version: string }).version
}

function openCodeEnvironment({ project_assets }: SessionType, configFolder: string): NodeJS.ProcessEnv {
  const { OPENCODE_DISABLE_PROJECT_CONFIG, OPENCODE_DISABLE_CLAUDE_CODE, OPENCODE_CONFIG, OPENCODE_CONFIG_CONTENT, ...inherited } = process.env
  const isolation = project_assets === 'all' ? {} : { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1' }
  return { ...inherited, ...isolation, OPENCODE_CONFIG_DIR: configFolder, OPENCODE_DISABLE_FREE_MODELS: '1' }
}
