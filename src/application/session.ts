import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Audience } from '../domain/control.ts'
import type { Declaration } from '../domain/declaration.ts'
import type { EngineOutcome, GuardrailFailure, GuardrailSettings } from '../domain/guardrail.ts'
import { SessionControl } from '../domain/session-control.ts'
import { SessionModels, type AgentSettings } from '../domain/session-models.ts'
import type { PermissionRule, SessionResult, SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import type { ConversationIndex } from '../infrastructure/conversation-index.ts'
import { readActivity, totalUsage } from '../infrastructure/opencode/activity.ts'
import { toOpenCodeAgent } from '../infrastructure/opencode/agent-file.ts'
import { ConversationLog } from '../infrastructure/opencode/conversation-log.ts'
import { prepareDatabase } from '../infrastructure/opencode/database.ts'
import { OpenCode } from '../infrastructure/opencode/open-code.ts'
import { saveRecord } from '../infrastructure/records.ts'
import { BoardIssues } from '../infrastructure/tickets/board-issues.ts'
import { AgentPackage } from './agent-package.ts'
import { GuardrailEngine, readOutcome } from './guardrail-engine.ts'
import type { GateSettings } from './permission-gate.ts'
import { TicketDeclaration } from './ticket-declaration.ts'

/** OpenCode gets this time to stop its processes before the tool kills it. */
const STOP_TIME_MS = 10_000
const PLUGIN_SOURCE = join(import.meta.dirname, '../entry/plugin.ts')

export interface SessionOptions {
  /** The folder where the agent works. */
  project: string
  sessionType: SessionType
  guardrails: GuardrailSettings[]
  tools: Record<string, string>
  /** Gets the conversations of the session. */
  index: ConversationIndex
  /** With a prompt, the agent does one task with no person present. Without it, OpenCode opens its interface. */
  prompt?: string
  keepFolder: boolean
  /** The id of the ticket. The agent must then declare a result with a tool. */
  ticket?: string
  /** Stops OpenCode when it aborts. */
  signal?: AbortSignal
}

/** What the plugin in the OpenCode process needs. */
export interface PluginSettings {
  /** The folder of the guardrails in the session folder. */
  engineFolder: string
  /** The folder where the agent works. */
  project: string
  /** The model that writes the synopsis of each conversation. */
  synopsisModel: string
  /** The model that judges the tool calls in the permission mode "auto". */
  approvalModel?: string
  /** Adds the tools that declare the result of a ticket. */
  hasTicket: boolean
  gate: GateSettings
}

export async function runSession({ project, sessionType: selectedType, guardrails, tools, index, prompt, keepFolder, ticket, signal }: SessionOptions): Promise<SessionResult> {
  const audience = audienceOf({ prompt, ticket })
  const control = new SessionControl(selectedType, audience)
  control.check()
  // The last rule that matches decides, so these rules come after those of the session type.
  const sessionType = { ...selectedType, permissions: [...selectedType.permissions, ...control.permissions()] }
  const folder = mkdtempSync(join(tmpdir(), `asm-session-${sessionType.name}-`))
  const start = new Date()
  try {
    const configFolder = createConfigFolder(folder, project, sessionType, control)
    runSetupCommands(sessionType.setup, project)
    const engineFolder = join(folder, 'guardrails')
    await startGuardrails(engineFolder, { project, tools, guardrails })
    const plugin: PluginSettings = {
      engineFolder,
      project,
      synopsisModel: sessionType.synopsisModel ?? new SessionModels(sessionType).reference(),
      approvalModel: sessionType.approvalModel,
      hasTicket: ticket !== undefined,
      gate: { mode: sessionType.permission_mode, isAttended: audience === 'person', rules: [readSkills(configFolder), ...sessionType.permissions] },
    }
    writePlugins(configFolder, plugin, sessionType)
    await prepareDatabase(OpenCode.path, OpenCode.version)
    const exitCode = await startOpenCode({ project, sessionType, prompt, configFolder, signal })
    const outcome = readOutcome(engineFolder)
    const declaration = TicketDeclaration.read(folder)
    const failures = guardrailFailures(outcome, guardrails, { exitCode, isUnattended: prompt !== undefined, declaration })
    const activity = readActivity(folder)
    const conversations = new ConversationLog(folder, project).conversations()
    try {
      saveRecord({ start, project, sessionType, ticket, exitCode, failures: failures.map(({ name }) => name), outcome, declaration, activity })
    } catch (error) {
      // The result of the agent is more important than its record.
      console.error(`Warning: cannot save the record of the session. ${error instanceof Error ? error.message : error}`)
    }
    try {
      const board = new BoardIssues()
      const linked = conversations.map((conversation) => ({ ...conversation, issues: [...(ticket ? [ticket] : []), ...board.existing(conversation.issues ?? [])] }))
      await index.save(linked, sessionType, start)
    } catch (error) {
      console.error(`Warning: cannot add the session to the index of the conversations. ${error instanceof Error ? error.message : error}`)
    }
    return { exitCode, failures, declaration, report: activity.report, cost: totalUsage(activity, 'cost'), conversations: conversations.map(({ id }) => id) }
  } finally {
    if (keepFolder) console.error(`Session folder: ${folder}`)
    else rmSync(folder, { recursive: true, force: true })
  }
}

function audienceOf({ prompt, ticket }: Pick<SessionOptions, 'prompt' | 'ticket'>): Audience {
  if (ticket !== undefined) return 'ticket'
  return prompt === undefined ? 'person' : 'nobody'
}

/** Installs the agent package and writes the OpenCode configuration. Returns the folder that OpenCode reads. */
function createConfigFolder(folder: string, project: string, sessionType: SessionType, control: SessionControl): string {
  const configFolder = join(folder, '.opencode')
  mkdirSync(configFolder)
  new AgentPackage(folder, sessionType).install()

  // apm writes skills for all harnesses here, but OpenCode reads skills only from its configuration folder.
  const sharedSkills = join(folder, '.agents/skills')
  const skills = join(configFolder, 'skills')
  if (existsSync(sharedSkills)) renameSync(sharedSkills, skills)
  convertAgentFiles(join(configFolder, 'agents'), new SessionModels(sessionType).agents())

  const ownInstructions = join(folder, 'session-instructions.md')
  if (sessionType.instructions) writeFileSync(ownInstructions, sessionType.instructions)
  const controlInstructions = join(folder, 'session-control.md')
  writeFileSync(controlInstructions, control.instructions())
  const instructions = [join(folder, 'AGENTS.md'), ...projectInstructions(project, sessionType), ownInstructions, controlInstructions].filter(existsSync)
  const config = openCodeConfig(sessionType, { skillIds: fileNames(skills), instructions, mcpServers: installedMcpServers(folder) })
  writeFileSync(join(configFolder, 'opencode.json'), JSON.stringify(config, null, 2))
  return configFolder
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
  const models = new SessionModels(sessionType)
  const settings = models.agents()
  return {
    ...sessionType.opencode,
    model: sessionType.model,
    // The root "model" ignores the variant, so the primary agent needs the full reference.
    agents: { ...settings, build: { ...settings.build, model: models.reference() } },
    permissions: sessionType.permissions,
    // Without these rules, OpenCode can select a hosted model when the model of the session is not usable.
    policies: [
      ...allowOnly('provider.use', models.providers()),
      // The isolation settings of OpenCode do not hide the skills in ~/.agents/skills.
      ...(sessionType.project_assets === 'all' ? [] : allowOnly('skill.use', skillIds)),
      ...sessionType.permissions.map(toPolicy),
    ],
    instructions,
    mcp: { servers: mcpServers },
  }
}

/**
 * The permissions of an agent file have priority over the permissions of the session, but no agent can override a
 * policy. An "allow" policy only cancels an earlier "deny" policy, so the order of the rules keeps its meaning.
 */
function toPolicy({ action, resource, effect }: PermissionRule): object {
  return { action: 'tool.use', resource: `${action}:${resource}`, effect: effect === 'deny' ? 'deny' : 'allow' }
}

/** The skills are outside the project, but the agent must read their files in each permission mode. */
function readSkills(configFolder: string): PermissionRule {
  return { action: 'external_directory', resource: `${realpathSync(configFolder)}/skills/*`, effect: 'allow' }
}

function allowOnly(action: string, resources: string[]): object[] {
  return [{ action, resource: '*', effect: 'deny' }, ...resources.map((resource) => ({ action, resource, effect: 'allow' }))]
}

export function runSetupCommands(commands: readonly string[], project: string): void {
  for (const command of commands) {
    console.error(`Setup: ${command}`)
    const { status, signal } = spawnSync(command, { cwd: project, shell: true, stdio: ['ignore', 2, 2] })
    if (status !== 0) throw new UserError(`The setup command failed with ${signal ?? `exit code ${status}`}: ${command}`)
  }
}

async function startGuardrails(engineFolder: string, settings: Parameters<typeof GuardrailEngine.start>[1]): Promise<void> {
  await GuardrailEngine.requireFiles(settings.guardrails)
  try {
    await GuardrailEngine.start(engineFolder, settings)
  } catch (error) {
    throw new UserError(`The guardrails cannot start.\n${error instanceof Error ? error.message : error}`, { cause: error })
  }
}

/** OpenCode loads each file in the folder "plugins" of its configuration folder as a plugin. */
function writePlugins(configFolder: string, settings: PluginSettings, sessionType: SessionType): void {
  const plugins = join(configFolder, 'plugins')
  mkdirSync(plugins, { recursive: true })
  const source = `import { createPlugin } from ${JSON.stringify(PLUGIN_SOURCE)}\nexport default createPlugin(${JSON.stringify(settings)})\n`
  writeFileSync(join(plugins, 'agentic-session-manager.ts'), source)

  // A copy of the file could not import the files beside the original. The prefix keeps the plugin of the tool.
  const ownPlugins = join(sessionType.folder, sessionType.name, 'plugins')
  for (const name of fileNames(ownPlugins).filter((file) => /\.[jt]s$/.test(file))) {
    writeFileSync(join(plugins, `session-${name}`), `export { default } from ${JSON.stringify(join(ownPlugins, name))}\n`)
  }
}

interface EndOfSession {
  exitCode: number
  isUnattended: boolean
  declaration?: Declaration
}

function guardrailFailures({ checked, failures }: EngineOutcome, guardrails: GuardrailSettings[], { exitCode, isUnattended, declaration }: EndOfSession): GuardrailFailure[] {
  const hasStopGuardrail = guardrails.some(({ hooks }) => hooks.includes('stop'))
  // The work is not complete after a request for help, so no guardrail checks it.
  if (!hasStopGuardrail || declaration?.kind === 'help') return []
  // The hook that starts these guardrails is experimental. If it does not run, the work is not verified.
  // After a stop, only a declared result needs this check: without one, the exit code already tells that the work is not complete.
  if (isUnattended && !checked && (exitCode === 0 || declaration)) return [{ name: 'agentic-session-manager', reason: 'The session ended, but the guardrails did not check the result.' }]
  return failures
}

interface StartOptions extends Pick<SessionOptions, 'project' | 'sessionType' | 'prompt' | 'signal'> {
  configFolder: string
}

function startOpenCode({ project, sessionType, prompt, configFolder, signal }: StartOptions): Promise<number> {
  // "--auto" allows each tool call that no rule denies. In the other permission modes, the gate in the plugin decides.
  const args = prompt === undefined
    ? ['--standalone']
    : ['run', '--standalone', ...(sessionType.permission_mode === 'allow_all' ? ['--auto'] : []), '--model', new SessionModels(sessionType).reference(), '--', prompt]
  const child = spawn(OpenCode.path, args, { cwd: project, env: openCodeEnvironment(sessionType, configFolder), stdio: 'inherit' })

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

function openCodeEnvironment({ project_assets }: SessionType, configFolder: string): NodeJS.ProcessEnv {
  const { OPENCODE_DISABLE_PROJECT_CONFIG, OPENCODE_DISABLE_CLAUDE_CODE, OPENCODE_CONFIG, OPENCODE_CONFIG_CONTENT, ...inherited } = process.env
  const isolation = project_assets === 'all' ? {} : { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1' }
  return { ...inherited, ...isolation, OPENCODE_CONFIG_DIR: configFolder, OPENCODE_DISABLE_FREE_MODELS: '1' }
}
