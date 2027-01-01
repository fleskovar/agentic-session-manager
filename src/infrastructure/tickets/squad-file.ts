import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { SessionType } from '../../domain/session.ts'
import type { Squad, SquadAgent, SquadMember } from '../../domain/squad.ts'
import { UserError } from '../../domain/user-error.ts'
import type { WorkerConfig } from '../../domain/worker.ts'
import type { QueueAccess } from '../../domain/worker-run.ts'
import { duration } from '../duration.ts'
import { boardPath, controlSettings, loadModelAliases, loadSessionType, readYaml } from '../settings.ts'
import { BoardLocation } from './board-location.ts'
import { Roster } from './roster.ts'
import { workerSettings } from './worker-file.ts'

export const SQUADS = '.asm/squads'
export const SQUAD_FILE_END = '.squad.yml'
const CLI = join(import.meta.dirname, '../../entry/cli.ts')
const LPM_PROVIDER = ['provider', 'lpm']

/** The name is also the name of a git branch and of a folder. */
const agentName = z.string().regex(/^\w[\w-]*$/, 'use only letters, digits, "-" and "_" in the name of an agent')

const { provider } = workerSettings.shape

const squadAgent = workerSettings.extend({
  role: z.string().min(1).optional(),
  description: z.string().optional(),
  escalate: z.string().optional(),
  provider: provider.extend({ command: provider.shape.command.prefault([process.execPath, CLI, ...LPM_PROVIDER]) }).prefault({}),
  idle_timeout: duration.prefault('8h'),
  max_turns: workerSettings.shape.max_turns.default(3),
})

const squadSettings = controlSettings.extend({
  description: z.string().default(''),
  board: boardPath.optional(),
  agents: z.record(agentName, squadAgent).refine((agents) => Object.keys(agents).length > 0, 'write at least one agent'),
})

/** A squad file of the project. */
export class SquadFile {
  readonly project: string
  readonly squad: Squad
  /** The people and the roles of the board that the file names. Without the `lpm` provider, a squad needs no board. */
  readonly roster: Roster | undefined
  readonly #file: string

  /**
   * Reads and checks the full file, so that a mistake stops the command before the board changes. `mainProject` is the
   * project folder in the main checkout.
   */
  constructor(project: string, name: string, mainProject: string) {
    const names = SquadFile.names(project)
    if (!names.includes(name)) throw new UserError(`The squad "${name}" does not exist. Available: ${names.sort().join(', ') || 'none. To create one: asm squad new <name>'}.`)
    this.project = project
    this.#file = join(project, SQUADS, `${name}${SQUAD_FILE_END}`)
    const { agents, ...settings } = readYaml(this.#file, squadSettings)
    const aliases = loadModelAliases(project)
    const withModels = Object.entries(agents).map(([agent, worker]) => [agent, { ...worker, route: aliases.applyToRoutes(worker.route, this.#file) }] as const)
    this.squad = { name, ...settings, agents: Object.fromEntries(withModels) }
    const board = new BoardLocation(mainProject, this.squad.board)
    this.roster = this.#usesLpm() ? new Roster(board.folder) : undefined
    for (const [agent, settings] of Object.entries(this.squad.agents)) this.#check(agent, settings)
  }

  /** The names of the squad files of the project. */
  static names(project: string): string[] {
    const folder = join(project, SQUADS)
    return existsSync(folder) ? readdirSync(folder).filter((file) => file.endsWith(SQUAD_FILE_END)).map((file) => file.slice(0, -SQUAD_FILE_END.length)) : []
  }

  /** How to reach the queue of this agent. `mainProject` is the project folder in the main checkout. */
  queue(agent: string, mainProject: string): QueueAccess {
    const { identity, provider, board } = this.worker(agent)
    return { folder: mainProject, board: board === undefined ? undefined : new BoardLocation(mainProject, board).folder, identity, provider }
  }

  /** The settings for the worker of this agent, with the ids of the board. A squad with a board must join it first. `copy` is the name of a temporary copy of the agent. */
  worker(agent: string, copy?: string): WorkerConfig {
    const { role, description, escalate, ...settings } = this.agent(agent)
    const isAgent = escalate !== undefined && Object.hasOwn(this.squad.agents, escalate)
    return {
      ...settings,
      autonomy: settings.autonomy ?? this.squad.autonomy,
      permission_mode: settings.permission_mode ?? this.squad.permission_mode,
      board: this.squad.board,
      identity: this.#idOf(copy ?? agent),
      escalate: escalate === undefined ? undefined : { to: this.#idOf(escalate), kind: isAgent ? 'agent' : 'person', support_ticket: isAgent },
    }
  }

  /** Only an agent with a role can have a copy, because a copy gets the tickets of the role. */
  member(agent: string, copy?: string): SquadMember {
    const { role } = this.agent(agent)
    if (copy === undefined) return { squad: this.squad.name, agent, role }
    if (role === undefined) throw new UserError(`The agent "${agent}" has no role, so a copy would get no ticket. Write the key "role" in ${this.#file}.`)
    if (Object.hasOwn(this.squad.agents, copy)) throw new UserError(`"${copy}" is an agent of the squad "${this.squad.name}". Use a different name for the copy.`)
    return { squad: this.squad.name, agent: copy, role, copy_of: agent }
  }

  agent(name: string): SquadAgent {
    const { name: squad, agents } = this.squad
    const agent = Object.hasOwn(agents, name) ? agents[name] : undefined
    if (!agent) throw new UserError(`The squad "${squad}" has no agent "${name}". Available: ${Object.keys(agents).join(', ')}.`)
    return agent
  }

  #usesLpm(): boolean {
    return Object.values(this.squad.agents).some(({ provider }) => provider.command.slice(-2).join(' ') === LPM_PROVIDER.join(' '))
  }

  /** A different provider gets the name in the file. */
  #idOf(name: string): string {
    return this.roster ? this.roster.idOf(name) : name
  }

  #check(agent: string, { session_type, role, escalate }: SquadAgent): void {
    const { board } = this.#sessionType(agent, session_type)
    if (board !== undefined && board !== this.squad.board) throw this.#mistake(agent, 'session_type', `this session type names the board "${board}". A squad has one board. Write it in the key "board" of this file.`)
    const agents = Object.keys(this.squad.agents)
    // The board ignores the case of a name. It cannot find an assignee when a person and a role have the same name.
    if (this.roster?.kindOf(agent) === 'role') throw this.#mistake(agent, undefined, `the board has a role with the name "${agent}". Use a different name for the agent.`)
    if (role && agents.some((name) => name.toLowerCase() === role.toLowerCase())) throw this.#mistake(agent, 'role', `"${role}" is also the name of an agent. Use a different name, or remove the role.`)
    if (role && this.roster?.kindOf(role) === 'person') throw this.#mistake(agent, 'role', `the board has a person with the name "${role}". Use a different name for the role, or delete the person.`)
    if (escalate === agent) throw this.#mistake(agent, 'escalate', 'an agent cannot help itself.')
    if (escalate && this.roster && !agents.includes(escalate) && this.roster.kindOf(escalate) !== 'person') {
      const people = this.roster.members().map(({ name }) => name)
      throw this.#mistake(agent, 'escalate', `"${escalate}" is not an agent of this file or a person on the board. Available: ${[...new Set([...agents, ...people])].join(', ')}.`)
    }
  }

  #sessionType(agent: string, name: string): SessionType {
    try {
      return loadSessionType(this.project, name)
    } catch (error) {
      throw this.#mistake(agent, 'session_type', error instanceof Error ? error.message : String(error))
    }
  }

  #mistake(agent: string, key: string | undefined, message: string): UserError {
    return new UserError(`${this.#file} is not valid:\n  ${['agents', agent, key].filter(Boolean).join('.')}: ${message}`)
  }
}
