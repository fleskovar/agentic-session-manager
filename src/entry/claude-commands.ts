import { ProjectSetup } from '../application/project-setup.ts'
import { WorkspaceSession } from '../application/workspace-session.ts'
import { findSettings } from '../application/worktree.ts'
import type { Interviewer } from '../domain/interviewer.ts'
import { ClaudeCode } from '../infrastructure/claude/claude-code.ts'
import { Repository } from '../infrastructure/repository.ts'
import { loadSessionType } from '../infrastructure/settings.ts'

const NO_SESSION = 'This checkout has no active session for Claude Code.'
const NEW_CONVERSATION = 'Start a new conversation in Claude Code to use the change. An open conversation keeps its earlier instructions.'

/** The commands "asm claude session new", "end" and "status". */
export class ClaudeCommands {
  readonly #interviewer: Interviewer
  readonly #session: WorkspaceSession

  constructor(interviewer: Interviewer) {
    this.#interviewer = interviewer
    const folder = process.cwd()
    this.#session = new WorkspaceSession(new Repository(folder).root() ?? folder, new ClaudeCode(process.env))
  }

  async start(name: string): Promise<void> {
    const setup = new ProjectSetup(process.cwd(), this.#interviewer)
    // This check comes before the copy of a ready-made session type.
    this.#session.requireSupport(setup.findSessionType(name))
    await setup.addSessionType(name)
    const sessionType = loadSessionType(findSettings(process.cwd()), name)
    for (const message of await this.#session.start(sessionType)) console.error(message)
    console.log(`The session type "${sessionType.reference}" is active for Claude Code in this checkout.`)
    this.#printChanges()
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
    for (const problem of this.#session.problems()) console.log(problem)
  }

  /** The parts of the session that the files of the project do not show. */
  #printChanges(): void {
    const servers = this.#session.servers()
    if (servers.length > 0) console.log(`  MCP servers in all worktrees of this repository: ${servers.join(', ')}`)
    for (const [name, value] of Object.entries(this.#session.variables())) console.log(`  ${name}=${value}`)
  }
}
