import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stringify } from 'yaml'
import type { Interviewer } from '../domain/interviewer.ts'
import { UserError } from '../domain/user-error.ts'
import type { WorkerBasics } from '../domain/worker.ts'
import { guardrailNames } from '../infrastructure/guardrails/config.ts'
import { listSessionTypes } from '../infrastructure/settings.ts'
import { Templates } from '../infrastructure/templates.ts'
import { TestCommandFinder } from '../infrastructure/test-command-finder.ts'
import { findSettings } from './worktree.ts'

/** The guardrail that needs a command of the project. */
const TESTS = 'tests'
const TEST_COMMAND = 'TEST_COMMAND'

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

  /** Copies a ready-made session type and its guardrails, if the project does not have the session type. */
  async addSessionType(name: string): Promise<void> {
    const existing = listSessionTypes(this.project)
    if (existing.some((type) => type.name === name)) return
    const types = this.#templates.sessionTypes()
    const type = types.find((template) => template.name === name)
    if (!type) {
      const available = new Set([...existing, ...types].map((known) => known.name))
      throw new UserError(`The session type "${name}" does not exist. Available: ${[...available].sort().join(', ')}.`)
    }
    const needsCommand = type.guardrails.includes(TESTS) && !guardrailNames(this.project).includes(TESTS)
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
