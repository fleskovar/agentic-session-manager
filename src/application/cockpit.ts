import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { TicketAttempt } from '../domain/attempt.ts'
import type { Person } from '../domain/interviewer.ts'
import { SessionModels } from '../domain/session-models.ts'
import type { QueuedTicket } from '../domain/ticket.ts'
import { UserError } from '../domain/user-error.ts'
import type { AgentMessage, StopMode } from '../domain/worker-command.ts'
import type { QueueAccess, RunningTicket, WorkerRun } from '../domain/worker-run.ts'
import { hasPrice, totalUsage } from '../infrastructure/opencode/activity.ts'
import { OpenCode } from '../infrastructure/opencode/open-code.ts'
import { ProcessTree } from '../infrastructure/process-tree.ts'
import { RunFolder } from '../infrastructure/run-folder.ts'
import { loadSessionType } from '../infrastructure/settings.ts'
import { TicketHistory } from '../infrastructure/ticket-history.ts'
import { Provider } from '../infrastructure/tickets/provider.ts'
import { SQUAD_FILE_END, SquadFile, SQUADS } from '../infrastructure/tickets/squad-file.ts'
import type { Cost, Overview, SquadOverview, TicketTotal, WaitingTicket, WorkerOverview, WorkerState } from './overview.ts'
import { RunRecovery } from './run-recovery.ts'
import { SquadRunner } from './squad-runner.ts'

const POLL_MS = 100
/** A worker that does not answer a request to kill its agent in this time is not able to do it. */
const KILL_ANSWER_MS = 5000
const QUEUE_REFRESH_MS = 30_000

/** One run at the moment of an overview. */
interface SeenRun {
  run: WorkerRun
  isAlive: boolean
}

/** The last answer of a provider about its queue. */
interface QueueAnswer {
  tickets: QueuedTicket[]
  /** The start of the request in milliseconds. */
  time: number
  problem?: string
  isLoading: boolean
  /** The tickets that the workers had at the start of the request. */
  active: string[]
  /** The number of attempts at the start of the request. */
  attempts: number
}

/** A squad file with the time of its last change. */
interface LoadedSquad {
  changed: number
  file?: SquadFile
  problem?: string
}

/** What a person can see and do for all workers of a project. It draws nothing. */
export class Cockpit {
  readonly #mainProject: string
  readonly #project: string
  readonly #history: TicketHistory
  readonly #queues = new Map<string | undefined, QueueAnswer>()
  readonly #squads = new Map<string, LoadedSquad>()
  /** The runs that got a request to kill their agent. */
  readonly #killed = new Set<string>()

  /** `project` has the settings. It is different from `mainProject` in a worktree. */
  constructor(mainProject: string, project: string) {
    this.#mainProject = mainProject
    this.#project = project
    this.#history = new TicketHistory(mainProject)
  }

  overview(): Overview {
    const runs = RunFolder.all(this.#mainProject).map((folder): SeenRun => ({ run: folder.read(), isAlive: folder.isAlive() }))
    const names = new Set([...SquadFile.names(this.#project).sort(), ...runs.flatMap(({ run: { squad } }) => squad ?? [])])
    const squads = [...names].map((name) => this.#squadOverview(name, runs.filter(({ run }) => run.squad === name)))
    const others = this.#squadOverview(undefined, runs.filter(({ run }) => run.squad === undefined))
    return { squads: others.workers.length > 0 ? [...squads, others] : squads }
  }

  /** The agent gets the text. Only an agent that works can read it. */
  sendMessage(id: string, text: string, interrupt: boolean): void {
    const command: AgentMessage = { kind: 'message', text, interrupt }
    const folder = this.#activeRun(id)
    if (!folder.read().ticket) throw new UserError('This agent has no ticket now, so it cannot read a message.')
    folder.send(command)
  }

  /** Ends the run of a worker. After a request to kill, this function waits until the agent is dead. */
  async stop(id: string, mode: StopMode): Promise<void> {
    const folder = this.#activeRun(id)
    folder.send({ kind: 'stop', mode })
    if (mode !== 'kill') return
    const isRepeated = this.#killed.has(id)
    this.#killed.add(id)
    if (isRepeated || !await this.#answers(folder)) await this.#endProcess(folder)
  }

  /** Returns a ticket that waits for a person to the queue. */
  async resume(squad: string | undefined, ticket: string, message: string): Promise<void> {
    const crashed = RunFolder.all(this.#mainProject).find((folder) => folder.read().ticket?.id === ticket && !folder.isAlive())
    if (crashed) await new RunRecovery(this.#mainProject).recover(crashed, 'returned', message)
    else {
      const access = this.#accessOf(squad, ticket)
      try {
        await new Provider(access, () => {}).release({ ticket, message: message || undefined })
      } catch (error) {
        throw new UserError(`The queue cannot take ${ticket} back. Return the ticket yourself. ${error instanceof Error ? error.message : error}`, { cause: error })
      }
      this.#history.release(ticket)
    }
    await this.refreshQueue(squad)
  }

  async start(squad: string, agent: string, person: Person): Promise<void> {
    await this.#runner(squad).start([agent], person)
  }

  async copy(squad: string, agent: string, person: Person): Promise<void> {
    await this.#runner(squad).copy(agent, person)
  }

  /** Shows the live conversation in the terminal until the person leaves it. */
  async openConversation(id: string): Promise<void> {
    const folder = this.#activeRun(id)
    const connection = folder.connection()
    if (!connection) throw new UserError('This agent has no conversation now.')
    if (folder.isWatched()) throw new UserError('A different cockpit shows this conversation.')
    await folder.watch(() => OpenCode.watch(connection))
  }

  /** The file with the lines of a worker. */
  logFile(id: string): string {
    const { logFile } = RunFolder.open(this.#mainProject, id)
    if (!existsSync(logFile)) throw new UserError('This worker started in a terminal, so its lines are only there.')
    return logFile
  }

  /** Asks the provider of the squad for the upcoming tickets. */
  async refreshQueue(squad: string | undefined): Promise<void> {
    const time = Date.now()
    const earlier = this.#queues.get(squad)
    const progress = { active: this.#activeTickets(), attempts: this.#history.attempts().length }
    this.#queues.set(squad, { tickets: earlier?.tickets ?? [], problem: earlier?.problem, time: earlier?.time ?? 0, isLoading: true, ...progress })
    const answer: QueueAnswer = { tickets: [], time, isLoading: false, ...progress }
    try {
      answer.tickets = await new Provider(this.#accessOf(squad), () => {}).list()
    } catch (error) {
      answer.problem = `The queue gives no list. ${error instanceof Error ? error.message : error}`
    }
    // A request that started later can end first.
    if ((this.#queues.get(squad)?.time ?? 0) <= time) this.#queues.set(squad, answer)
  }

  #squadOverview(name: string | undefined, runs: SeenRun[]): SquadOverview {
    const loaded = name === undefined ? undefined : this.#loadSquad(name)
    const workers = this.#workers(loaded?.file, runs)
    const attempts = this.#history.attempts().filter(({ squad }) => squad === name)
    const queue = this.#queueOf(name, runs, loaded?.file)
    const members = new Set(workers.flatMap(({ agent, role }) => [agent, role]).flatMap((text) => text?.toLowerCase() ?? []))
    const active = new Set(runs.flatMap(({ run: { ticket } }) => ticket?.id ?? []))
    const own = queue.tickets.filter(({ id, assignee }) => assignee !== undefined && members.has(assignee.toLowerCase()) && !active.has(id))
    // While the worker saves a result, the history has the attempt already.
    const isRecorded = (run: string, ticket: RunningTicket) => attempts.some((attempt) => attempt.run === run && attempt.ticket === ticket.id && attempt.time > ticket.started)
    const activeCosts = runs.flatMap(({ run: { id, ticket } }) => (ticket && !isRecorded(id, ticket) ? [costOfTicket(ticket)] : []))
    const today = new Date().toDateString()
    return {
      name,
      workers,
      needsPerson: this.#waiting(name, runs, queue, own),
      completed: this.#totals(attempts),
      upcoming: own.filter(({ state }) => state !== 'waits_for_person'),
      queueProblem: loaded?.problem ?? queue.problem,
      costToday: sumOf([...attempts.filter(({ time }) => new Date(time).toDateString() === today).map(costOf), ...activeCosts]),
      costTotal: sumOf([...attempts.map(costOf), ...activeCosts]),
    }
  }

  /** The agents of the file in its order, then the other runs that are interesting now. */
  #workers(file: SquadFile | undefined, runs: SeenRun[]): WorkerOverview[] {
    const members = Object.entries(file?.squad.agents ?? {}).map(([agent, { role, session_type }]): WorkerOverview => {
      // The list has the newest run first, but an older one can still be alive.
      const own = runs.filter(({ run }) => run.agent === agent)
      const seen = own.find(({ isAlive }) => isAlive) ?? own[0]
      if (seen) return { ...describeRun(seen), role }
      const sessionType = loadSessionType(this.#project, session_type)
      return { agent, role, session_type, model: new SessionModels(sessionType).reference(), state: 'stopped', isActive: false, cost: sumOf([]) }
    })
    const today = new Date().toDateString()
    const others = runs.filter(({ run, isAlive }, index) => {
      if (members.some(({ agent }) => agent === run.agent)) return false
      const isNewest = runs.findIndex((other) => other.run.agent === run.agent) === index
      const isOfToday = run.copy_of === undefined && new Date(run.started).toDateString() === today
      return isAlive || (isNewest && (run.exit_code === undefined || isOfToday))
    })
    return [...members, ...others.map(describeRun)]
  }

  /** The history knows the tickets of this computer. The queue also knows what a person changed on the board. */
  #waiting(squad: string | undefined, runs: SeenRun[], queue: QueueAnswer, own: QueuedTicket[]): WaitingTicket[] {
    const crashed = runs.flatMap(({ run, isAlive }): WaitingTicket[] => (run.ticket && !isAlive && run.exit_code === undefined
      ? [{ id: run.ticket.id, title: run.ticket.title, reason: 'crashed', agent: run.agent, since: run.phase_since }]
      : []))
    const unreported = new Set(runs.flatMap(({ run, isAlive }) => (isAlive && run.ticket ? [run.ticket.id] : [])))
    const flagged = new Set(queue.tickets.filter(({ state }) => state === 'waits_for_person').map(({ id }) => id))
    // While a worker has the ticket, the board does not have its result yet, so a list of that time says nothing about it.
    const isOld = ({ time, ticket }: TicketAttempt) => queue.time > Date.parse(time) && queue.problem === undefined && !queue.active.includes(ticket)
    const known = this.#history.waiting()
      // The board does not know the result before the worker told it, so a resume must wait for that.
      .filter((attempt) => attempt.squad === squad && !unreported.has(attempt.ticket) && (flagged.has(attempt.ticket) || !isOld(attempt)))
      .map(({ ticket, title, result, agent, message, time }): WaitingTicket => ({ id: ticket, title, reason: result, agent, message, since: time }))
    const present = new Set([...crashed, ...known].map(({ id }) => id))
    const others = own.filter(({ id, state }) => state === 'waits_for_person' && !present.has(id)).map(({ id, title, assignee }): WaitingTicket => ({ id, title, reason: 'flagged', agent: assignee }))
    return [...crashed, ...known, ...others]
  }

  /** The tickets that the squad completed or gave to a different agent. */
  #totals(attempts: TicketAttempt[]): TicketTotal[] {
    const groups = [...Map.groupBy(attempts, ({ ticket }) => ticket).entries()]
    return groups.flatMap(([id, all]): TicketTotal[] => {
      const last = all.at(-1)
      if (!last || last.needs_person || !['done', 'escalated'].includes(last.result)) return []
      const seconds = all.reduce((sum, attempt) => sum + attempt.seconds, 0)
      return [{ id, title: last.title, result: last.result, attempts: all.length, agents: [...new Set(all.map(({ agent }) => agent))], seconds, cost: sumOf(all.map(costOf)) }]
    }).sort((left, right) => attempts.findLastIndex(({ ticket }) => ticket === right.id) - attempts.findLastIndex(({ ticket }) => ticket === left.id))
  }

  /** The last answer. An old one starts a new request in the background. */
  #queueOf(squad: string | undefined, runs: SeenRun[], file: SquadFile | undefined): QueueAnswer {
    const answer = this.#queues.get(squad) ?? { tickets: [], time: 0, isLoading: false, active: [], attempts: 0 }
    const hasQueue = file !== undefined || runs.some(({ run }) => run.queue)
    const hasProgress = answer.attempts !== this.#history.attempts().length || answer.active.join() !== this.#activeTickets().join()
    const isOld = hasProgress || Date.now() - answer.time > QUEUE_REFRESH_MS
    if (hasQueue && !answer.isLoading && isOld) void this.refreshQueue(squad)
    return answer
  }

  #activeTickets(): string[] {
    return RunFolder.all(this.#mainProject).flatMap((folder) => folder.read().ticket?.id ?? [])
  }

  /** All agents of a squad have the same board. The run that had the ticket knows its queue best. */
  #accessOf(squad: string | undefined, ticket?: string): QueueAccess {
    const attempt = this.#history.attempts().findLast((candidate) => candidate.ticket === ticket)
    const runs = RunFolder.all(this.#mainProject).map((folder) => folder.read()).filter((run) => run.squad === squad && run.queue)
    const access = (runs.find(({ agent }) => agent === attempt?.agent) ?? runs[0])?.queue
    if (access) return access
    const file = squad === undefined ? undefined : this.#loadSquad(squad).file
    const [agent] = Object.keys(file?.squad.agents ?? {})
    if (!file || agent === undefined) throw new UserError('No worker of this list reached its queue yet.')
    return file.queue(agent, this.#mainProject)
  }

  /** The check of a squad file asks the board, so this object reads a file again only after a change. */
  #loadSquad(name: string): LoadedSquad {
    const changed = statSync(join(this.#project, SQUADS, `${name}${SQUAD_FILE_END}`), { throwIfNoEntry: false })?.mtimeMs ?? 0
    const earlier = this.#squads.get(name)
    if (earlier?.changed === changed) return earlier
    const loaded: LoadedSquad = { changed }
    try {
      loaded.file = new SquadFile(this.#project, name, this.#mainProject)
    } catch (error) {
      loaded.problem = error instanceof Error ? error.message : String(error)
    }
    this.#squads.set(name, loaded)
    return loaded
  }

  #runner(squad: string): SquadRunner {
    return new SquadRunner(new SquadFile(this.#project, squad, this.#mainProject))
  }

  #activeRun(id: string): RunFolder {
    const folder = RunFolder.open(this.#mainProject, id)
    if (!folder.isAlive()) throw new UserError('This worker does not run now.')
    return folder
  }

  /** True when the worker ended its agent. */
  async #answers(folder: RunFolder): Promise<boolean> {
    for (const end = Date.now() + KILL_ANSWER_MS; Date.now() < end; await sleep(POLL_MS)) {
      if (['saving', 'stopped'].includes(folder.read().phase)) return true
    }
    return false
  }

  /** Does the work of a worker that hangs. */
  async #endProcess(folder: RunFolder): Promise<void> {
    const { pid } = folder.read()
    if (pid !== undefined) new ProcessTree(pid).kill()
    while (folder.isAlive()) await sleep(POLL_MS)
    await new RunRecovery(this.#mainProject).recover(folder, 'killed')
  }
}

function describeRun({ run, isAlive }: SeenRun): WorkerOverview {
  const { agent, role, copy_of, session_type, model, ticket } = run
  const ticketCost = ticket && costOfTicket(ticket)
  const cost = sumOf([{ amount: run.cost, isComplete: run.has_price }, ...(ticketCost ? [ticketCost] : [])])
  return { agent, role, copy_of, session_type, model, state: stateOf(run, isAlive), isActive: isAlive, run, cost, ticketCost }
}

function costOfTicket({ activity }: RunningTicket): Cost {
  return { amount: totalUsage(activity, 'cost'), isComplete: hasPrice(activity) }
}

function stateOf({ phase, exit_code }: WorkerRun, isAlive: boolean): WorkerState {
  if (isAlive) return phase
  if (exit_code === undefined) return 'crashed'
  return exit_code === 0 ? 'stopped' : 'failed'
}

function costOf({ cost, has_price }: TicketAttempt): Cost {
  return { amount: cost, isComplete: has_price }
}

function sumOf(costs: readonly Cost[]): Cost {
  return { amount: costs.reduce((sum, { amount }) => sum + amount, 0), isComplete: costs.every(({ isComplete }) => isComplete) }
}
