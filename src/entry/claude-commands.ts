import { GuardrailPackages } from '../application/guardrail-packages.ts'
import { ProjectSetup } from '../application/project-setup.ts'
import { WorkspaceSession } from '../application/workspace-session.ts'
import { findSettings, workspaceFolder } from '../application/worktree.ts'
import type { GuardrailChanges } from '../domain/guardrail.ts'
import type { Interviewer, Person } from '../domain/interviewer.ts'
import { ClaudeCode } from '../infrastructure/claude/claude-code.ts'
import { GuardrailCatalog } from '../infrastructure/guardrails/guardrail-catalog.ts'
import { Repository } from '../infrastructure/repository.ts'
import { loadProjectConfig, loadSessionType } from '../infrastructure/settings.ts'
import { Table } from './table.ts'

const NO_SESSION = 'This checkout has no active session for Claude Code.'
const NEW_CONVERSATION = 'Start a new conversation in Claude Code to use the change. An open conversation keeps its earlier instructions.'

/** The commands "asm claude session new", "end" and "status". */
export class ClaudeCommands {
  readonly #person: Person
  readonly #interviewer: Interviewer
  readonly #session: WorkspaceSession

  constructor(person: Person, interviewer: Interviewer) {
    this.#person = person
    this.#interviewer = interviewer
    const folder = process.cwd()
    this.#session = new WorkspaceSession(new Repository(folder).root() ?? folder, new ClaudeCode(process.env))
  }

  async start(name: string, changes: GuardrailChanges): Promise<void> {
    const setup = new ProjectSetup(process.cwd(), this.#interviewer)
    // This check comes before the copy of a ready-made session type.
    this.#session.requireSupport(setup.findSessionType(name))
    await setup.addSessionType(name)
    const project = findSettings(process.cwd())
    const sessionType = loadSessionType(project, name)
    const catalog = new GuardrailCatalog(project)
    const references = GuardrailCatalog.select(sessionType.guardrails, changes)
    const guardrails = catalog.load(references)
    const config = loadProjectConfig(project)
    await new GuardrailPackages(guardrails, config, workspaceFolder(project, process.cwd()), this.#person).prepare()
    for (const message of await this.#session.start({ sessionType, guardrails, guardrailFolders: catalog.folders(references), tools: config.tools })) console.error(message)
    console.log(`The session type "${sessionType.reference}" is active for Claude Code in this checkout.`)
    this.#printChanges()
    const unused = catalog.unused(references)
    if (unused.length > 0) console.log(`  Guardrails of the project that are not active: ${unused.join(', ')}. To use one: --guardrails-enable <name>`)
    this.#printProblems()
    console.log(NEW_CONVERSATION)
  }

  async end(): Promise<void> {
    const messages = await this.#session.end()
    for (const message of messages) console.error(message)
    console.log(messages.length === 0 ? NO_SESSION : NEW_CONVERSATION)
  }

  status(): void {
    const active = this.#session.active()
    console.log(active ? `Session type: ${active.sessionType}` : NO_SESSION)
    this.#printChanges()
    this.#printProblems()
  }

  #printProblems(): void {
    for (const problem of this.#session.problems()) console.log(problem)
  }

  /** The parts of the session that the files of the project do not show. */
  #printChanges(): void {
    const servers = this.#session.servers()
    if (servers.length > 0) console.log(`  MCP servers in all worktrees of this repository: ${servers.join(', ')}`)
    for (const [name, value] of Object.entries(this.#session.variables())) console.log(`  ${name}=${value}`)
    const guardrails = this.#session.active()?.engine.guardrails ?? []
    if (guardrails.length > 0) console.log('  Guardrails:')
    Table.ofGuardrails(guardrails).print('    ')
  }
}
