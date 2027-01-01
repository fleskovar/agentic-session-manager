import { isDeepStrictEqual } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import type { EngineOutcome } from '../domain/guardrail.ts'
import type { StopMode, WorkerCommand } from '../domain/worker-command.ts'
import type { BlockedCheck, RunningTicket, WorkerPhase, WorkerRun } from '../domain/worker-run.ts'
import { hasPrice, totalUsage } from '../infrastructure/opencode/activity.ts'
import { Repository } from '../infrastructure/repository.ts'
import type { RunFolder } from '../infrastructure/run-folder.ts'
import type { LiveSession, SessionObserver } from './session.ts'
import { CONTINUE_REQUEST, PARK_REQUEST, type TicketDeclaration } from './ticket-declaration.ts'

const POLL_MS = 500
const SHORT_WAIT_MS = 20
/** The list of the changed files needs some git commands, so it is not new at each poll. */
const CHANGES_MS = 3000
/** A stronger request replaces a weaker one. */
const STOP_MODES: StopMode[] = ['finish', 'park', 'kill']

/** The time that an agent can still use for its ticket. */
interface TimeLimit {
  controller: AbortController
  remaining: number
}

/** The side of a worker that a person talks to. It writes the state of the run, and applies the commands of the person. */
export class WorkerControl implements SessionObserver {
  readonly #folder: RunFolder
  readonly #stopping = new AbortController()
  #run: WorkerRun
  /** What the file contains now. */
  #written: WorkerRun | undefined
  #session: LiveSession | undefined
  #stopMode: StopMode | undefined
  /** The commands that wait until an agent works. */
  #pending: WorkerCommand[] = []
  #limit: TimeLimit | undefined
  #isAttended = false
  #isBusy = false
  #polledAt = performance.now()
  #changesAt = 0

  constructor(folder: RunFolder) {
    this.#folder = folder
    this.#run = folder.read()
  }

  get run(): WorkerRun {
    return this.#run
  }

  /** Nothing until a person asks the worker to stop. */
  get stopMode(): StopMode | undefined {
    return this.#stopMode
  }

  /** Aborts when a person asks the worker to stop. */
  get stopping(): AbortSignal {
    return this.#stopping.signal
  }

  /** Shows the run to the cockpit until the action ends. Returns the exit code of the action. */
  async live(action: () => Promise<number>): Promise<number> {
    return this.#folder.live(async () => {
      this.#update({ pid: process.pid })
      const timer = setInterval(() => void this.#poll(), POLL_MS)
      let exit_code = 1
      try {
        exit_code = await action()
        return exit_code
      } finally {
        clearInterval(timer)
        this.endTicket()
        this.#update({ phase: 'stopped', phase_since: new Date().toISOString(), exit_code })
      }
    })
  }

  describe(facts: Partial<WorkerRun>): void {
    this.#update(facts)
  }

  setPhase(phase: WorkerPhase): void {
    if (phase !== this.#run.phase) this.#update({ phase, phase_since: new Date().toISOString() })
  }

  startTicket(ticket: RunningTicket): void {
    this.#update({ ticket })
  }

  /** The worker recorded the result of the ticket. */
  endTicket(): void {
    const { ticket, cost, has_price } = this.#run
    if (ticket) this.#update({ ticket: undefined, cost: cost + totalUsage(ticket.activity, 'cost'), has_price: has_price && hasPrice(ticket.activity) })
  }

  /** Aborts after this time. The time that a person spends in the conversation does not count. */
  timeout(milliseconds: number): AbortSignal {
    this.#limit = { controller: new AbortController(), remaining: milliseconds }
    this.#polledAt = performance.now()
    return this.#limit.controller.signal
  }

  started(session: LiveSession): void {
    this.#session = session
    this.#changesAt = 0
    this.#folder.share(session.conversation.connection)
    this.#checkPerson()
    this.setPhase('working')
  }

  async continues(signal?: AbortSignal): Promise<boolean> {
    if (!this.#session) return false
    const { conversation, declaration } = this.#session
    // A message can arrive at the moment when the agent stops.
    while (this.#isBusy) await sleep(SHORT_WAIT_MS)
    this.#take()
    const hasMessage = this.#pending.some(({ kind }) => kind === 'message')
    if (this.#stopMode !== 'kill') await this.#applyPending()
    if (hasMessage) return true
    const wasAttended = this.#isAttended || this.#folder.isWatched()
    while (this.#folder.isWatched() && !signal?.aborted && !this.#isOver(declaration)) await sleep(POLL_MS, undefined, { signal }).catch(() => {})
    if (signal?.aborted || this.#isOver(declaration)) return false
    if (await conversation.isWorking().catch(() => false)) return true
    if (!wasAttended || declaration.hasResult()) return false
    declaration.attend(false)
    await conversation.send(CONTINUE_REQUEST)
    return true
  }

  ended(): void {
    this.#refreshTicket(true)
    this.#session = undefined
    this.#limit = undefined
    this.#isAttended = false
    this.#folder.unshare()
  }

  /** True when a person does not want to continue this session, although the conversation is open. */
  #isOver(declaration: TicketDeclaration): boolean {
    return this.#stopMode === 'kill' || (this.#stopMode === 'park' && declaration.hasResult())
  }

  /** One poll at a time, because a command can need some time. */
  async #poll(): Promise<void> {
    this.#countTime()
    if (this.#isBusy) return
    this.#isBusy = true
    try {
      this.#take()
      await this.#applyPending()
      this.#refreshTicket(false)
    } catch (error) {
      console.error(`[worker] Cannot apply a command of the cockpit. ${error instanceof Error ? error.message : error}`)
    } finally {
      this.#isBusy = false
    }
  }

  #countTime(): void {
    const now = performance.now()
    const passed = now - this.#polledAt
    this.#polledAt = now
    this.#checkPerson()
    if (!this.#limit || this.#isAttended) return
    this.#limit.remaining -= passed
    if (this.#limit.remaining <= 0) this.#limit.controller.abort()
  }

  /** Tells the plugin when a person comes to the conversation or leaves it. */
  #checkPerson(): void {
    const isAttended = this.#session !== undefined && this.#folder.isWatched()
    if (isAttended === this.#isAttended) return
    this.#session?.declaration.attend(isAttended)
    this.#isAttended = isAttended
  }

  /** Reads the new commands. A stop request has an effect at once, also when no agent works. */
  #take(): void {
    this.#pending.push(...this.#folder.takeCommands().filter((command) => command.kind === 'message' || this.#requestStop(command.mode)))
  }

  /** Returns false when an equal or stronger request came before. */
  #requestStop(mode: StopMode): boolean {
    if (this.#stopMode !== undefined && STOP_MODES.indexOf(mode) <= STOP_MODES.indexOf(this.#stopMode)) return false
    console.error(`[worker] A person asked the worker to stop: ${mode}.`)
    this.#stopMode = mode
    this.#stopping.abort()
    // This is the answer to the cockpit. Without it, the cockpit ends the process.
    if (mode === 'kill') this.setPhase('saving')
    return true
  }

  async #applyPending(): Promise<void> {
    if (!this.#session) return
    for (const command of this.#pending.splice(0)) await this.#apply(command, this.#session)
  }

  async #apply(command: WorkerCommand, { conversation, declaration }: LiveSession): Promise<void> {
    if (command.kind === 'message') {
      console.error(`[worker] Message from a person: ${command.text}`)
      await (command.interrupt ? conversation.interrupt(command.text) : conversation.send(command.text))
    } else if (command.mode === 'kill') conversation.kill()
    else if (command.mode === 'park') {
      declaration.requestPark()
      this.setPhase('parking')
      await conversation.send(PARK_REQUEST)
    }
  }

  /** Reads what the agent did. */
  #refreshTicket(isLast: boolean): void {
    const { ticket, folder } = this.#run
    if (!ticket || !this.#session) return
    const activity = this.#session.readActivity()
    const isNew = isLast || performance.now() - this.#changesAt > CHANGES_MS
    if (isNew) this.#changesAt = performance.now()
    const changes = isNew ? new Repository(folder).changedFiles(ticket.start) : ticket.changes
    this.#update({ ticket: { ...ticket, activity, changes, checks: blockedChecks(this.#session.readOutcome()) } })
  }

  #update(changes: Partial<WorkerRun>): void {
    this.#run = { ...this.#run, ...changes }
    if (isDeepStrictEqual(this.#run, this.#written)) return
    this.#folder.write(this.#run)
    this.#written = structuredClone(this.#run)
  }
}

function blockedChecks({ counts, failures }: EngineOutcome): BlockedCheck[] {
  return Object.entries(counts).filter(([, { block }]) => block > 0).map(([name, { block: blocks }]) => ({ name, blocks, reason: failures.find((failure) => failure.name === name)?.reason }))
}
