import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Squad, SquadAgent } from '../../domain/squad.ts'
import { UserError } from '../../domain/user-error.ts'
import type { WorkerConfig } from '../../domain/worker.ts'
import { loadSessionType, readYaml } from '../settings.ts'
import type { Roster } from './roster.ts'
import { duration, workerSettings } from './worker-file.ts'

export const SQUADS = '.agent_sessions/squads'
export const SQUAD_FILE_END = '.squad.yml'
const CLI = join(import.meta.dirname, '../../entry/cli.ts')

/** The name is also the name of a git branch and of a folder. */
const agentName = z.string().regex(/^\w[\w-]*$/, 'use only letters, digits, "-" and "_" in the name of an agent')

const squadAgent = workerSettings.extend({
  role: z.string().min(1).optional(),
  description: z.string().optional(),
  escalate: z.string().optional(),
  provider: workerSettings.shape.provider.prefault({ command: [process.execPath, CLI, 'provider', 'lpm'] }),
  idle_timeout: duration.prefault('8h'),
  max_turns: workerSettings.shape.max_turns.default(3),
})

const squadSettings = z.strictObject({
  description: z.string().default(''),
  agents: z.record(agentName, squadAgent).refine((agents) => Object.keys(agents).length > 0, 'write at least one agent'),
})

/** A squad file of the project. */
export class SquadFile {
  readonly project: string
  readonly squad: Squad
  readonly #file: string
  readonly #roster: Roster

  /** Reads and checks the full file, so that a mistake stops the command before the board changes. */
  constructor(project: string, name: string, roster: Roster) {
    const folder = join(project, SQUADS)
    const names = existsSync(folder) ? readdirSync(folder).filter((file) => file.endsWith(SQUAD_FILE_END)).map((file) => file.slice(0, -SQUAD_FILE_END.length)) : []
    if (!names.includes(name)) throw new UserError(`The squad "${name}" does not exist. Available: ${names.sort().join(', ') || 'none. To create one: agent squad new <name>'}.`)
    this.project = project
    this.#file = join(folder, `${name}${SQUAD_FILE_END}`)
    this.#roster = roster
    this.squad = { name, ...readYaml(this.#file, squadSettings) }
    for (const [agent, settings] of Object.entries(this.squad.agents)) this.#check(agent, settings)
  }

  /** The settings for the worker of this agent, with the ids of the board. The squad must join the board first. */
  worker(agent: string): WorkerConfig {
    const { role, description, escalate, ...settings } = this.agent(agent)
    const isAgent = escalate !== undefined && Object.hasOwn(this.squad.agents, escalate)
    return {
      ...settings,
      identity: this.#roster.idOf(agent),
      escalate: escalate === undefined ? undefined : { to: this.#roster.idOf(escalate), kind: isAgent ? 'agent' : 'person', support_ticket: isAgent },
    }
  }

  agent(name: string): SquadAgent {
    const { name: squad, agents } = this.squad
    const agent = Object.hasOwn(agents, name) ? agents[name] : undefined
    if (!agent) throw new UserError(`The squad "${squad}" has no agent "${name}". Available: ${Object.keys(agents).join(', ')}.`)
    return agent
  }

  #check(agent: string, { session_type, role, escalate }: SquadAgent): void {
    try {
      loadSessionType(this.project, session_type)
    } catch (error) {
      throw this.#mistake(agent, 'session_type', error instanceof Error ? error.message : String(error))
    }
    const agents = Object.keys(this.squad.agents)
    // The board ignores the case of a name. It cannot find an assignee when a person and a role have the same name.
    if (this.#roster.kindOf(agent) === 'role') throw this.#mistake(agent, undefined, `the board has a role with the name "${agent}". Use a different name for the agent.`)
    if (role && agents.some((name) => name.toLowerCase() === role.toLowerCase())) throw this.#mistake(agent, 'role', `"${role}" is also the name of an agent. Use a different name, or remove the role.`)
    if (role && this.#roster.kindOf(role) === 'person') throw this.#mistake(agent, 'role', `the board has a person with the name "${role}". Use a different name for the role, or delete the person.`)
    if (escalate === agent) throw this.#mistake(agent, 'escalate', 'an agent cannot help itself.')
    if (escalate && !agents.includes(escalate) && this.#roster.kindOf(escalate) !== 'person') {
      const people = this.#roster.members().map(({ name }) => name)
      throw this.#mistake(agent, 'escalate', `"${escalate}" is not an agent of this file or a person on the board. Available: ${[...new Set([...agents, ...people])].join(', ')}.`)
    }
  }

  #mistake(agent: string, key: string | undefined, message: string): UserError {
    return new UserError(`${this.#file} is not valid:\n  ${['agents', agent, key].filter(Boolean).join('.')}: ${message}`)
  }
}
