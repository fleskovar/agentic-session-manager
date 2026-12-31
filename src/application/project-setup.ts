import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify } from 'yaml'
import type { Interviewer } from '../domain/interviewer.ts'
import { SessionReference } from '../domain/session-reference.ts'
import type { SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import type { WorkerBasics } from '../domain/worker.ts'
import { GuardrailCatalog } from '../infrastructure/guardrails/guardrail-catalog.ts'
import { listSessionTypes } from '../infrastructure/settings.ts'
import { Templates } from '../infrastructure/templates.ts'
import { TEST_COMMAND_QUESTION, TestCommandFinder } from '../infrastructure/test-command-finder.ts'
import { BoardLocation } from '../infrastructure/tickets/board-location.ts'
import { Roster } from '../infrastructure/tickets/roster.ts'
import { SQUAD_FILE_END, SquadFile, SQUADS } from '../infrastructure/tickets/squad-file.ts'
import { SquadRunner } from './squad-runner.ts'
import { lookForSettings, mainProjectFolder } from './worktree.ts'

/** The guardrail that needs a command of the project. */
export const TESTS = 'tests'
export const TEST_COMMAND = 'TEST_COMMAND'

/** The session types that each squad has. */
const SENIOR = 'senior-developer'
const SUPERVISOR = 'supervisor'
const BUG_FIXER = 'bug-fixer'
const PRODUCT_MANAGER = 'technical-product-manager'
const SQUAD_TYPES = [SENIOR, BUG_FIXER, PRODUCT_MANAGER, SUPERVISOR]
/** The names of the agents that differ from their session types. */
const TROUBLESHOOTER_AGENT = 'troubleshooter'
const PRODUCT_MANAGER_AGENT = 'product-manager'
/** A new test must fail, so the guardrail "tests" would never pass for this type of ticket. The conditions check the failure. */
const WRITES_FAILING_TESTS = { when: { type: 'test' }, set: { guardrails: ['ticket-start', 'ticket-actions', 'ticket-done'] } }
/** All agents work on one branch for each feature. */
const PROVIDER = { options: { feature_branches: true } }
export const HUMAN_SUPERVISOR = 'Human Supervisor'
/** Words of a role with a special form. */
const WORDS: Record<string, string> = { csharp: 'C#', typescript: 'TypeScript' }
const DEPENDENCY_FOLDERS = ['node_modules', '.venv']

/** The parts of a new squad that have a default. */
export interface SquadOptions {
  /** The id of the person who decides. */
  person?: string
  /** The path of the board, for the squad file. */
  board?: string
}

/** Adds session types, workers and squads to a project. */
export class ProjectSetup {
  readonly #templates = new Templates()
  readonly #testCommands = new TestCommandFinder()
  /** The folder that contains, or will contain, the folder .asm. */
  readonly project: string
  readonly #interviewer: Interviewer

  /** Uses the closest project with settings. Without one, `folder` becomes the project. */
  constructor(folder: string, interviewer: Interviewer) {
    this.project = lookForSettings(folder) ?? folder
    this.#interviewer = interviewer
  }

  /**
   * Copies a ready-made session type and its guardrails, if the project does not have the session type. `text` can
   * select flavors. An unknown flavor stops the command before the first copy.
   */
  async addSessionType(text: string): Promise<void> {
    const { name, guardrails } = this.findSessionType(text)
    if (listSessionTypes(this.project).some((type) => type.name === name)) return
    const needsCommand = guardrails.some((reference) => GuardrailCatalog.toUse(reference).use === TESTS) && !new GuardrailCatalog(this.project).names().includes(TESTS)
    // The question comes first. Without an answer, the project gets no file.
    const command = needsCommand ? await this.#interviewer.ask(TEST_COMMAND_QUESTION, this.#testCommands.find(this.project)) : undefined
    // JSON text is also valid YAML text.
    if (command) this.#templates.copyGuardrail(TESTS, this.project, { [TEST_COMMAND]: JSON.stringify(command) })
    this.#templates.copySessionType(name, this.project)
  }

  /** Creates a worker file. Without answers, the file has placeholders to fill in. */
  addWorker(name: string, answers?: WorkerBasics): void {
    const { session_type, identity, max_cost, escalate } = answers ?? {}
    this.#templates.copyWorker(name, this.project, answers ? this.#yamlValues({ session_type, identity, max_cost, escalate }) : {})
  }

  /**
   * Writes a squad file with a supervisor, a senior developer, a troubleshooter, a product manager and one developer for
   * each session type in `developers`, and adds them to the board. A session type can have flavors.
   */
  async addSquad(name: string, developers: string[], { person, board }: SquadOptions = {}): Promise<void> {
    if (existsSync(join(this.project, SQUADS, `${name}${SQUAD_FILE_END}`))) throw new UserError(`The squad "${name}" exists. Change ${SQUADS}/${name}${SQUAD_FILE_END}, or use a different name.`)
    const references = developers.map((text) => new SessionReference(text))
    if (references.some(({ type }) => SQUAD_TYPES.includes(type) || type === PRODUCT_MANAGER_AGENT)) throw new UserError(`Each squad has these session types already: ${SQUAD_TYPES.join(', ')}. Name only the other developers.`)
    for (const text of [...developers, ...SQUAD_TYPES]) this.#requireLocalMain(this.findSessionType(text))
    const mainProject = mainProjectFolder(this.project)
    const roster = new Roster(new BoardLocation(mainProject, board).folder)
    const decider = roster.members().find(({ id }) => id === person)
    if (person && !decider) throw new UserError(`The board has no person "${person}". "lpm team" prints the ids.`)
    for (const text of [...developers, ...SQUAD_TYPES]) await this.addSessionType(text)
    this.#addProjectConfig()

    const { name: escalate } = decider ?? roster.findOrAdd(HUMAN_SUPERVISOR, 'decisions, access, review of epics')
    const members: Record<string, object> = {
      ...this.#developers(references),
      // A subscription reports no cost, so a limit has no effect.
      [SENIOR]: { role: this.#roleName(SENIOR), description: 'debugging, performance, critical components', session_type: this.#withFlavorsOf(references, SENIOR), escalate: SUPERVISOR, ticket_timeout: '90m', route: [WRITES_FAILING_TESTS] },
      // The board does not distinguish "troubleshooter" and "Troubleshooter", so this agent and the supervisor have no role.
      [TROUBLESHOOTER_AGENT]: { description: 'defects: finds the cause, proves it and corrects it', session_type: this.#withFlavorsOf(references, BUG_FIXER), escalate: SENIOR, ticket_timeout: '90m' },
      [PRODUCT_MANAGER_AGENT]: { role: this.#roleName(PRODUCT_MANAGER_AGENT), description: 'requirements, documents and release of the product', session_type: PRODUCT_MANAGER, escalate },
      [SUPERVISOR]: { description: 'planning, assignment, review of features', session_type: SUPERVISOR, escalate, commit: false, ticket_timeout: '30m', max_cost: 40 },
    }
    const agents = Object.fromEntries(Object.entries(members).map(([agent, settings]) => [agent, { ...settings, provider: PROVIDER }]))
    this.#templates.copySquad(name, this.project, stringify({ description: '', ...(board && { board }), agents }, { lineWidth: 0, aliasDuplicateObjects: false }))
    new SquadRunner(new SquadFile(this.project, name, mainProject)).join()
  }

  /** A session type of an earlier version can delete the commits of a feature branch with "git reset --hard origin/main". */
  #requireLocalMain({ name, folder, setup }: SessionType): void {
    if (setup.some((command) => command.includes('origin/main'))) throw new UserError(`The session type "${name}" in ${folder} is of an earlier version: its "setup" uses origin/main. A squad now merges into the local main. Move this file and the guardrails "published" and "review-done" out of .asm, then run the command again. The tool adds the new files.`)
  }

  /** Developers with the same session type and flavors get a number and share one role. */
  #developers(references: SessionReference[]): Record<string, object> {
    const names = references.map((reference) => reference.workerName())
    return Object.fromEntries(references.map((reference, index) => {
      const name = names[index] ?? ''
      const isOnlyOne = names.filter((other) => other === name).length === 1
      const agent = isOnlyOne ? name : `${name}-${names.slice(0, index + 1).filter((other) => other === name).length}`
      const role = this.#roleName(name)
      return [agent, { ...(role.toLowerCase() === agent ? {} : { role }), description: 'general code, tests, documents', session_type: `${reference}`, escalate: SENIOR, max_cost: 10 }]
    }))
  }

  /** The senior developer helps the other developers, so it gets their flavors that its session type also has. */
  #withFlavorsOf(developers: SessionReference[], name: string): string {
    const { flavors } = this.findSessionType(name)
    const selected = developers.flatMap((developer) => developer.flavors).filter((flavor) => Object.hasOwn(flavors, flavor))
    return new SessionReference([name, ...selected].join('+')).toString()
  }

  /** For example "Python Developer" for the worker "python-developer". */
  #roleName(worker: string): string {
    return worker.split('-').map((word) => WORDS[word] ?? word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
  }

  /** The agents in a worktree need the dependencies that git ignores. */
  #addProjectConfig(): void {
    const file = join(this.project, '.asm/config.yml')
    if (existsSync(file)) {
      console.error('Kept   .asm/config.yml')
      return
    }
    const link = DEPENDENCY_FOLDERS.filter((name) => existsSync(join(this.project, name)) && spawnSync('git', ['check-ignore', '--quiet', name], { cwd: this.project }).status === 0)
    writeFileSync(file, stringify({ worktree: { link, copy: [], run: [] } }))
    console.error('Added  .asm/config.yml')
  }

  /** A session type of the project has priority over the ready-made type with the same name. */
  findSessionType(text: string): SessionType {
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
}
