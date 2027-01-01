import { setTimeout as sleep } from 'node:timers/promises'
import type { Autonomy, ControlSettings } from '../domain/control.ts'
import type { GuardrailSettings } from '../domain/guardrail.ts'
import type { PermissionRule, SessionOverrides, SessionResult, SessionType } from '../domain/session.ts'
import { SessionControl } from '../domain/session-control.ts'
import type { FailureAction, Ticket, TicketBranch, TicketProvider } from '../domain/ticket.ts'
import { UserError } from '../domain/user-error.ts'
import type { Escalation, WorkerConfig } from '../domain/worker.ts'
import type { ConversationIndex } from '../infrastructure/conversation-index.ts'
import { GuardrailCatalog } from '../infrastructure/guardrails/guardrail-catalog.ts'
import { Repository, type StartState } from '../infrastructure/repository.ts'
import { Provider } from '../infrastructure/tickets/provider.ts'
import { runSession, runSetupCommands } from './session.ts'

const PROVIDER_ATTEMPTS = 3
const PROVIDER_RETRY_MS = 2000
const INTERRUPTED = 'A person or the system stopped the worker.'

/** A push needs a rule in the session type that names it. */
const NO_PUSH: PermissionRule = { action: 'shell', resource: 'git push*', effect: 'deny' }
/** Only for "commit: false". Nobody would check the commits of the agent. */
const NO_COMMIT: PermissionRule = { action: 'shell', resource: 'git commit*', effect: 'deny' }

/** The agent must not change the rules that check its work. */
const PROTECTED_RULES: GuardrailSettings = {
  name: 'worker-rules',
  use: 'protected-files',
  hooks: ['start', 'after-tool', 'stop'],
  maxBlocks: 3,
  options: { files: ['.asm/**'], new_files: 'delete' },
}

/** The text of a ticket can tell a person to update the board and commit. In a worker, this program does that. */
const WORKER_RULES = `

## Rules of this session

A worker program gave you this ticket. These rules have priority over the text above.

- Do not change the status, the assignee or the flag of the ticket. The worker does this after it checks your work.
- Do not change to a different git branch. If you make commits, the worker joins them into one commit for the ticket.
- Do not push, unless the instructions of your session tell you to do it.
- When the work is complete, call the tool \`complete_ticket\` with a short report. It has the content that your instructions request for the last message. The worker adds the report to the ticket and closes it. A message without this call does not close the ticket.
- If the ticket is a review, the report is the result. To approve, call \`complete_ticket\`. To request changes, first create one child ticket of the reviewed ticket for each change. Without an open child ticket, the worker closes the reviewed ticket.
- If you cannot complete the ticket, call the tool \`ask_for_help\`.
`

export interface WorkerOptions {
  /** The folder where the agent works. */
  project: string
  /** The folder with the session types and the guardrails. It is different from `project` in a worktree. */
  settingsFolder: string
  /** The folder with the board. It is different from `project` in a worktree. */
  boardFolder: string
  worker: WorkerConfig
  sessionType: SessionType
  /** The options of the command line. They have priority over a route. */
  control: ControlSettings
  tools: Record<string, string>
  index: ConversationIndex
}

/** Why the agent did not complete a ticket. */
abstract class Unfinished {
  readonly message: string
  abstract readonly action: FailureAction
  /** The worker stops with this exit code. Without it, the worker continues with the next ticket. */
  readonly exitCode?: number

  constructor(message: string) {
    this.message = message
  }

  /** Who gets the ticket. Without an owner, an escalated ticket waits for any person. */
  nextOwner(_escalation: Escalation | undefined): Escalation | undefined {
    return undefined
  }
}

/** The ticket needs a different agent or a person. */
class Escalate extends Unfinished {
  readonly action = 'escalate'

  override nextOwner(escalation: Escalation | undefined): Escalation | undefined {
    return escalation
  }
}

/** The agent works alone and cannot do the ticket. A different agent must not get it. */
class WaitForPerson extends Unfinished {
  readonly action = 'escalate'
}

/** The ticket is not the cause, so it goes back to the queue. The next ticket would probably have the same problem. */
class Retry extends Unfinished {
  readonly action = 'retry'
  override readonly exitCode: number

  constructor(message: string, exitCode: number) {
    super(message)
    this.exitCode = exitCode
  }
}

interface TicketOutcome {
  /** Without it, the work is complete. */
  failure?: Unfinished
  /** The report that the agent declared, or its last message. */
  report: string
  /** The state after the setup commands. */
  start: StartState
  conversations: string[]
}

interface SessionSetup {
  sessionType: SessionType
  guardrails: GuardrailSettings[]
}

interface StopSignals {
  isInterrupted: boolean
  isLate: boolean
}

/** Does the tickets of one queue, one after the other. */
export class Worker {
  readonly #options: WorkerOptions
  readonly #worker: WorkerConfig
  /** Makes the session settings of a ticket. */
  readonly #prepare: (ticket: Ticket) => SessionSetup
  readonly #provider: Provider
  readonly #repository: Repository
  readonly #interrupt = new AbortController()
  /** In US dollars, for all sessions of this run. */
  #cost = 0

  constructor(options: WorkerOptions) {
    this.#options = options
    this.#worker = options.worker
    // Read all files now, so that a ticket cannot change the rules of the next ticket.
    this.#prepare = prepareSessions(options)
    this.#repository = new Repository(options.project)
    this.#provider = new Provider(options.boardFolder, options.worker)
  }

  /** Does tickets until there is no ticket for `idle_timeout`, or until a signal. Returns the exit code. */
  async run(): Promise<number> {
    this.#repository.requireClean()
    const onSignal = () => {
      if (!this.#interrupt.signal.aborted) log('Stopping. The worker saves the changes first.')
      this.#interrupt.abort()
    }
    process.on('SIGINT', onSignal).on('SIGTERM', onSignal)
    try {
      return await this.#doTickets()
    } finally {
      process.off('SIGINT', onSignal).off('SIGTERM', onSignal)
    }
  }

  async #doTickets(): Promise<number> {
    let idleSince = Date.now()
    let isFirst = true
    while (!this.#interrupt.signal.aborted) {
      const ticket = isFirst ? await firstTicket(this.#provider) : await nextTicket(this.#provider)
      isFirst = false
      if (!ticket) {
        const remaining = idleSince + this.#worker.idle_timeout - Date.now()
        if (remaining <= 0) {
          log('No ticket during the idle timeout.')
          return 0
        }
        await this.#pause(remaining)
        continue
      }
      const exitCode = await this.#doTicket(ticket)
      if (exitCode !== undefined) return exitCode
      if (this.#worker.max_cost !== undefined && this.#cost >= this.#worker.max_cost) {
        log(`The worker stops, because its sessions cost ${this.#cost.toFixed(2)} USD and "max_cost" is ${this.#worker.max_cost}.`)
        return 0
      }
      idleSince = Date.now()
    }
    return 0
  }

  /** Returns an exit code when the worker must stop. */
  async #doTicket(ticket: Ticket): Promise<number | undefined> {
    log(`${ticket.id}: ${ticket.title}`)
    if (this.#worker.max_turns !== undefined) {
      if (ticket.turns === undefined) {
        return this.#giveBack(ticket, { start: this.#repository.state(), report: '', conversations: [] }, new Retry('The worker has "max_turns", but the provider returned a ticket without "turns".', 1))
      }
      if (ticket.turns > this.#worker.max_turns) return this.#askPerson(ticket, ticket.turns - 1)
    }
    const home = this.#repository.state()
    try {
      const obstacle = ticket.branch && await this.#enterBranch(ticket, ticket.branch)
      if (obstacle) return await this.#giveBack(ticket, { start: home, report: '', conversations: [] }, obstacle)
      const outcome = await this.#workOn(ticket)
      return outcome.failure ? await this.#giveBack(ticket, outcome, outcome.failure) : await this.#finish(ticket, outcome)
    } finally {
      // With "commit: false", the changes stay where a person can review them.
      if (ticket.branch && this.#repository.changes() === '') this.#repository.goTo(home)
    }
  }

  /**
   * Waits while a different worktree uses the branch. A returned ticket would count as a turn. Returns why the worker
   * cannot use the branch, or nothing after it selected the branch.
   */
  async #enterBranch({ id }: Ticket, branch: TicketBranch): Promise<Unfinished | undefined> {
    const end = Date.now() + this.#worker.idle_timeout
    let hasLog = false
    try {
      while (!this.#repository.enter(branch)) {
        if (this.#interrupt.signal.aborted) return new Retry(INTERRUPTED, 0)
        const remaining = end - Date.now()
        if (remaining <= 0) return new Retry(`A different worktree uses the branch "${branch.name}". "git worktree list" shows its folder. To release the branch, run "git switch --detach" there.`, 1)
        if (!hasLog) log(`${id}: the worker waits, because a different worktree uses the branch "${branch.name}".`)
        hasLog = true
        await this.#pause(remaining)
      }
      return undefined
    } catch (error) {
      return new Retry(error instanceof Error ? error.message : String(error), 1)
    }
  }

  /** Waits for `poll_interval`, but not longer than `limit`. A signal ends the pause. */
  async #pause(limit: number): Promise<void> {
    await sleep(Math.min(this.#worker.poll_interval, limit), undefined, { signal: this.#interrupt.signal }).catch(() => {})
  }

  /** Without a next owner, the ticket waits for a person. A different agent would only take another turn. */
  async #askPerson(ticket: Ticket, turns: number): Promise<undefined> {
    const message = `This ticket reached the limit "max_turns" of the worker. Agents took it ${turns} times and did not complete it. A person must decide how to continue. The count starts again when the person clears the flag.`
    await callUntilDone(`fail ${ticket.id}`, () => this.#provider.fail({ ticket: ticket.id, message, report: '', conversations: [], action: 'escalate' }))
    log(`${ticket.id}: no session, because the ticket reached "max_turns".`)
  }

  async #workOn(ticket: Ticket): Promise<TicketOutcome> {
    const { project, tools, index } = this.#options
    const timeout = AbortSignal.timeout(this.#worker.ticket_timeout)
    const signal = AbortSignal.any([this.#interrupt.signal, timeout])
    let start = this.#repository.state()
    // For the setup commands and the guardrails. Only a session of a worker has a ticket.
    process.env.ASM_TICKET = ticket.id
    try {
      const { sessionType, guardrails } = this.#prepare(ticket)
      runSetupCommands(sessionType.setup, project)
      // A setup command can update the branch, and those commits are not the work of this ticket.
      start = this.#repository.state()
      const session = await runSession({ project, ticket: ticket.id, prompt: ticket.prompt + WORKER_RULES, tools, index, keepFolder: false, signal, sessionType: { ...sessionType, setup: [] }, guardrails })
      this.#cost += session.cost
      if (this.#worker.max_cost !== undefined && session.cost === 0) {
        log(`${ticket.id}: the session reported no cost, so "max_cost" cannot limit it. OpenCode possibly has no price for the model.`)
      }
      return { failure: findFailure(session, sessionType.autonomy, { isInterrupted: this.#interrupt.signal.aborted, isLate: timeout.aborted }), report: reportOf(session), start, conversations: session.conversations }
    } catch (error) {
      if (!(error instanceof UserError)) log(String(error instanceof Error ? error.stack : error))
      const message = `The session did not start: ${error instanceof Error ? error.message : error}`
      return { failure: new Retry(message, this.#interrupt.signal.aborted ? 0 : 1), report: '', start, conversations: [] }
    }
  }

  async #finish(ticket: Ticket, outcome: TicketOutcome): Promise<number | undefined> {
    const { start, report, conversations } = outcome
    let commit: string | undefined
    if (this.#worker.commit) {
      try {
        commit = this.#repository.commit(start, `${ticket.id}: ${ticket.title}`)
      } catch (error) {
        const message = `The worker cannot commit the changes. ${error instanceof Error ? error.message : error}`
        return this.#giveBack(ticket, outcome, new Escalate(message))
      }
    }
    const hasChanges = this.#worker.commit ? commit !== undefined : this.#repository.changes() !== ''
    await callUntilDone(`complete ${ticket.id}`, () => this.#provider.complete({ ticket: ticket.id, report: hasChanges ? report : `${report}\n\nNo file changed.`, conversations, commit }))
    log(`${ticket.id}: complete${commit ? `, commit ${commit.slice(0, 10)}` : ''}`)
    if (this.#worker.commit || !hasChanges) return undefined
    log('The worker stops, because "commit" is false and the folder has changes to review.')
    return 0
  }

  async #giveBack(ticket: Ticket, { start, report, conversations }: TicketOutcome, unfinished: Unfinished): Promise<number | undefined> {
    const { message, action, exitCode } = unfinished
    const branch = this.#repository.saveAndRestore(start, ticket.id, `${ticket.id}: unfinished work`)
    await callUntilDone(`fail ${ticket.id}`, () =>
      this.#provider.fail({ ticket: ticket.id, message, report, conversations, branch, action, escalate: unfinished.nextOwner(this.#worker.escalate) }))
    log(`${ticket.id}: not complete${branch ? `, changes in ${branch}` : ''}. ${message}`)
    return exitCode
  }
}

/** Returns a function that makes the session settings of a ticket. An invalid name or mode in a route fails here. */
function prepareSessions({ settingsFolder, worker, sessionType, control }: WorkerOptions): (ticket: Ticket) => SessionSetup {
  const build = (overrides: SessionOverrides[]) => {
    const route: SessionOverrides = Object.assign({}, ...overrides)
    const autonomy = control.autonomy ?? route.autonomy ?? worker.autonomy ?? sessionType.autonomy
    const permission_mode = control.permission_mode ?? route.permission_mode ?? worker.permission_mode ?? sessionType.permission_mode
    const merged: SessionType = { ...sessionType, ...route, autonomy, permission_mode }
    new SessionControl(merged, 'ticket').check()
    return {
      sessionType: { ...merged, permissions: [...merged.permissions, NO_PUSH, ...(worker.commit ? [] : [NO_COMMIT]), ...merged.permissions.filter(isPushRule)] },
      guardrails: [...new GuardrailCatalog(settingsFolder).load(GuardrailCatalog.select(merged.guardrails, worker.guardrails)), PROTECTED_RULES],
    }
  }
  build([])
  for (const { set } of worker.route) build([set])
  return ({ metadata }) => build(worker.route.filter(({ when }) => matches(when, metadata)).map(({ set }) => set))
}

/** The last rule that matches decides, so these rules come after the denied commands. */
function isPushRule({ action, resource }: PermissionRule): boolean {
  return action === 'shell' && resource.startsWith('git push')
}

function matches(when: Record<string, unknown>, metadata: Record<string, unknown>): boolean {
  return Object.entries(when).every(([key, expected]) => {
    const value = metadata[key]
    return Array.isArray(value) ? value.includes(expected) : value === expected
  })
}

/** The board shows this text to a person. */
function reportOf({ declaration, report }: SessionResult): string {
  if (declaration?.kind !== 'complete') return report
  const assumptions = declaration.assumptions.map((assumption) => `- ${assumption}`)
  return [declaration.report, ...(assumptions.length > 0 ? [`Assumptions:\n\n${assumptions.join('\n')}`] : [])].join('\n\n')
}

function findFailure({ exitCode, failures, declaration }: SessionResult, autonomy: Autonomy, { isInterrupted, isLate }: StopSignals): Unfinished | undefined {
  // The guardrails allowed this result, and one of them possibly closed the ticket. A stop after that must not discard the work.
  if (declaration?.kind === 'complete' && failures.length === 0) return undefined
  if (isInterrupted) return new Retry(INTERRUPTED, 0)
  if (declaration?.kind === 'help') {
    const message = `The agent asked for help: ${declaration.reason}`
    return autonomy === 'auto' ? new WaitForPerson(message) : new Escalate(message)
  }
  if (isLate) return new Escalate('The agent did not finish before the ticket timeout.')
  // For example, the model provider is not available. The ticket is not the cause, so it stays in the queue.
  if (exitCode !== 0) return new Retry(`OpenCode stopped with exit code ${exitCode}.`, 1)
  if (failures.length > 0) return new Escalate(failures.map(({ name, reason }) => `The guardrail "${name}" failed: ${reason}`).join('\n\n'))
  if (!declaration) return new Escalate('The agent stopped and did not declare a result. Its last message can contain a question.')
  return undefined
}

/** An error of the first call is most often a mistake in the settings or a missing program, so a new attempt does not help. */
async function firstTicket(provider: TicketProvider): Promise<Ticket | null> {
  try {
    return await provider.next()
  } catch (error) {
    throw new UserError(`The worker stops, because it cannot get its first ticket. ${error instanceof Error ? error.message : error}`, { cause: error })
  }
}

async function nextTicket(provider: TicketProvider): Promise<Ticket | null> {
  try {
    return await provider.next()
  } catch (error) {
    log(`Cannot get a ticket. The worker tries again. ${error instanceof Error ? error.message : error}`)
    return null
  }
}

/** The board must agree with the repository before the next ticket starts. */
async function callUntilDone(name: string, call: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (attempt === PROVIDER_ATTEMPTS) throw new UserError(`The worker stops, because the provider cannot record "${name}". Update the ticket yourself.\n${message}`, { cause: error })
      log(`${message} The worker tries again.`)
      await sleep(PROVIDER_RETRY_MS)
    }
  }
}

function log(message: string): void {
  console.error(`[worker] ${message}`)
}
