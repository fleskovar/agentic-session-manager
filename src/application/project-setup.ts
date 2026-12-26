import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify } from 'yaml'
import type { Interviewer } from '../domain/interviewer.ts'
import { SessionReference } from '../domain/session-reference.ts'
import type { SessionType } from '../domain/session.ts'
import type { SquadMember } from '../domain/team.ts'
import { UserError } from '../domain/user-error.ts'
import type { WorkerBasics } from '../domain/worker.ts'
import { guardrailNames } from '../infrastructure/guardrails/config.ts'
import { listSessionTypes } from '../infrastructure/settings.ts'
import { Templates } from '../infrastructure/templates.ts'
import { TestCommandFinder } from '../infrastructure/test-command-finder.ts'
import { Roster } from '../infrastructure/tickets/roster.ts'
import { findSettings, mainProjectFolder } from './worktree.ts'

/** The guardrail that needs a command of the project. */
const TESTS = 'tests'
const TEST_COMMAND = 'TEST_COMMAND'

/** The session types that each squad has. */
const SENIOR = 'senior-developer'
const SUPERVISOR = 'supervisor'
export const HUMAN_SUPERVISOR = 'Human Supervisor'
/** Words of a role with a special form. */
const WORDS: Record<string, string> = { csharp: 'C#', typescript: 'TypeScript' }
const DEPENDENCY_FOLDERS = ['node_modules', '.venv']

/** Adds session types, workers and squads to a project. */
export class ProjectSetup {
  readonly #templates = new Templates()
  readonly #testCommands = new TestCommandFinder()
  /** The folder that contains, or will contain, the folder .agent_sessions. */
  readonly project: string
  readonly #interviewer: Interviewer

  /** Uses the closest project with settings. Without one, `folder` becomes the project. */
  constructor(folder: string, interviewer: Interviewer) {
    this.project = this.#findProject(folder)
    this.#interviewer = interviewer
  }

  /**
   * Copies a ready-made session type and its guardrails, if the project does not have the session type. `text` can
   * select flavors. An unknown flavor stops the command before the first copy.
   */
  async addSessionType(text: string): Promise<void> {
    const { name, guardrails } = this.#findSessionType(text)
    if (listSessionTypes(this.project).some((type) => type.name === name)) return
    const needsCommand = guardrails.includes(TESTS) && !guardrailNames(this.project).includes(TESTS)
    // The question comes first. Without an answer, the project gets no file.
    const command = needsCommand ? await this.#interviewer.ask('Command that runs the tests', this.#testCommands.find(this.project)) : undefined
    this.#templates.copySessionType(name, this.project)
    if (command) this.#setTestCommand(command)
  }

  /** Creates a worker file. Without answers, the file has placeholders to fill in. */
  addWorker(name: string, answers?: WorkerBasics): void {
    const { session_type, identity, max_cost, escalate } = answers ?? {}
    this.#templates.copyWorker(name, this.project, answers ? this.#yamlValues({ session_type, identity, max_cost, escalate }) : {})
  }

  /**
   * Adds a supervisor, a senior developer and one developer for each session type in `developers`, to the project and to
   * the board. A session type can have flavors. A second call adds only what is absent. `person` is the id of the person who decides.
   */
  async addSquad(developers: string[], person?: string): Promise<SquadMember[]> {
    const references = developers.map((text) => new SessionReference(text))
    if (references.some(({ type }) => type === SENIOR || type === SUPERVISOR)) throw new UserError(`Each squad has a ${SENIOR} and a ${SUPERVISOR} already. Name only the other developers.`)
    for (const text of developers) this.#findSessionType(text)
    const roster = new Roster(mainProjectFolder(this.project))
    if (person && !roster.members().some(({ id }) => id === person)) throw new UserError(`The board has no person "${person}". "lpm team" prints the ids.`)
    for (const text of [...developers, SENIOR, SUPERVISOR]) await this.addSessionType(text)
    this.#addProjectConfig()

    const decider = person ?? roster.findOrAdd(HUMAN_SUPERVISOR, 'decisions, access, review of epics').id
    const supervisor = roster.findOrAdd('Supervisor', 'planning, assignment, review of features')
    const senior = roster.findOrAdd('Senior Developer', 'debugging, performance, critical components')
    this.#addSquadWorker(SUPERVISOR, { session_type: SUPERVISOR, identity: supervisor.id, commit: false, ticket_timeout: '30m', max_cost: 40, escalate: { to: decider, kind: 'person' } })
    // A subscription reports no cost, so a limit has no effect.
    this.#addSquadWorker(SENIOR, { session_type: this.#withFlavorsOf(references, SENIOR), identity: senior.id, ticket_timeout: '90m', max_cost: undefined, escalate: { to: supervisor.id, kind: 'agent', support_ticket: true } })
    const names = references.map((reference) => reference.workerName())
    const members = names.map((name, index) => {
      const number = names.slice(0, index + 1).filter((other) => other === name).length
      const worker = number === 1 ? name : `${name}-${number}`
      const developer = roster.findOrAdd(this.#roleName(worker), 'general code, tests, documents')
      this.#addSquadWorker(worker, { session_type: `${references[index]}`, identity: developer.id, escalate: { to: senior.id, kind: 'agent', support_ticket: true } })
      return { ...developer, worker }
    })
    return [...members, { ...senior, worker: SENIOR }, { ...supervisor, worker: SUPERVISOR }]
  }

  /** The senior developer helps the other developers, so it gets their flavors that its session type also has. */
  #withFlavorsOf(developers: SessionReference[], name: string): string {
    const { flavors } = this.#findSessionType(name)
    const selected = developers.flatMap((developer) => developer.flavors).filter((flavor) => Object.hasOwn(flavors, flavor))
    return new SessionReference([name, ...selected].join('+')).toString()
  }

  #addSquadWorker(name: string, settings: Record<string, unknown>): void {
    this.#templates.copyWorker(name, this.project, this.#yamlValues(settings))
  }

  /** For example "Python Developer" for the worker "python-developer". */
  #roleName(worker: string): string {
    return worker.split('-').map((word) => WORDS[word] ?? word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
  }

  /** The agents in a worktree need the board and the dependencies that git ignores. */
  #addProjectConfig(): void {
    const file = join(this.project, '.agent_sessions/config.yml')
    if (existsSync(file)) {
      console.error('Kept   .agent_sessions/config.yml')
      return
    }
    const link = DEPENDENCY_FOLDERS.filter((name) => existsSync(join(this.project, name)) && spawnSync('git', ['check-ignore', '--quiet', name], { cwd: this.project }).status === 0)
    writeFileSync(file, stringify({ worktree: { link, copy: [], run: ['lpm worktree link'] } }))
    console.error('Added  .agent_sessions/config.yml')
  }

  /** A session type of the project has priority over the ready-made type with the same name. */
  #findSessionType(text: string): SessionType {
    const reference = new SessionReference(text)
    const types = [...listSessionTypes(this.project), ...this.#templates.sessionTypes()]
    const type = types.find(({ name }) => name === reference.type)
    if (!type) throw new UserError(`The session type "${reference.type}" does not exist. Available: ${[...new Set(types.map(({ name }) => name))].sort().join(', ')}.`)
    return reference.addFlavors(type)
  }

  /** YAML text in one line for each value. A key without a value gets an empty text. */
  #yamlValues(settings: Record<string, unknown>): Record<string, string> {
    return Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, value === undefined ? '' : stringify(value, { collectionStyle: 'flow', lineWidth: 0 }).trim()]))
  }

  #findProject(folder: string): string {
    try {
      return findSettings(folder)
    } catch (error) {
      if (error instanceof UserError) return folder
      throw error
    }
  }

  #setTestCommand(command: string): void {
    const file = join(this.project, '.agent_sessions/guardrails', TESTS, 'guardrail.yml')
    // JSON text is also valid YAML text. The function prevents a special meaning of "$" in the command.
    writeFileSync(file, readFileSync(file, 'utf8').replace(TEST_COMMAND, () => JSON.stringify(command)))
  }
}
