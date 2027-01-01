import { styleText } from 'node:util'
import type { SquadOverview, TicketTotal, WaitingTicket, WorkerOverview } from '../application/overview.ts'
import type { QueuedTicket } from '../domain/ticket.ts'
import type { RunningTicket } from '../domain/worker-run.ts'
import { ScreenText, type ScreenSize } from './screen-text.ts'

const WAITING_TEXTS: Record<WaitingTicket['reason'], string> = {
  crashed: 'its worker crashed',
  done: 'complete',
  escalated: 'asked for help',
  flagged: 'waits on the board',
  killed: 'killed by you',
  parked: 'parked by you',
  returned: 'returned',
}
type LineColour = 'red' | 'gray' | 'yellow' | 'reset'

const MIN_TICKET_ROWS = 3
const MAX_MESSAGE_ROWS = 4

/** The start of the selected line. */
export const SELECTED = '> '

/** Draws a full squad. */
export class SquadView {
  /** The ids of the lines that a person can select, from the top to the bottom. */
  static keys({ needsPerson, workers }: SquadOverview): string[] {
    return [...needsPerson.map(SquadView.ticketKey), ...workers.map(SquadView.workerKey)]
  }

  static ticketKey({ id }: WaitingTicket): string {
    return `ticket ${id}`
  }

  static workerKey({ agent }: WorkerOverview): string {
    return `worker ${agent}`
  }

  render(squad: SquadOverview, { width, rows }: ScreenSize, selected: string): string[] {
    const top = [...this.#title(squad, width), '', ...this.#waiting(squad.needsPerson, width, selected), ...this.#workers(squad.workers, width, selected), '']
    const problem = squad.queueProblem === undefined ? [] : ScreenText.wrap(squad.queueProblem, width, 2).map((line) => styleText('yellow', line))
    const space = Math.max(MIN_TICKET_ROWS, rows - top.length - problem.length - 1)
    const half = Math.floor((width - 2) / 2)
    const completed = [styleText('bold', 'COMPLETED'), ...SquadView.completed(squad.completed.slice(0, space), half)]
    const upcoming = [styleText('bold', 'UPCOMING'), ...SquadView.upcoming(squad.upcoming.slice(0, space), half)]
    return [...top, ...ScreenText.sideBySide(completed, upcoming, width), ...problem]
  }

  static completed(tickets: readonly TicketTotal[], width: number): string[] {
    if (tickets.length === 0) return ['none']
    return ScreenText.table(tickets.map(({ id, result, seconds, cost, attempts, title }) => [id, result, ScreenText.duration(seconds), ScreenText.cost(cost), `×${attempts}`, title]), width, 5)
  }

  static upcoming(tickets: readonly QueuedTicket[], width: number): string[] {
    if (tickets.length === 0) return ['none']
    return ScreenText.table(tickets.map((ticket) => [ticket.id, SquadView.#queueText(ticket), ticket.assignee ?? '', ticket.title]), width, 3)
  }

  /** What a worker does now. */
  static activity({ state, run }: WorkerOverview): string {
    switch (state) {
      case 'starting': return 'starts'
      case 'waiting': return 'waits for a ticket'
      case 'setup': return 'prepares the project'
      case 'parking': return `parking for ${ScreenText.since(run?.phase_since ?? '')}`
      case 'saving': return 'saves the work'
      case 'failed': return 'stopped with an error'
      case 'working': return SquadView.#agentActivity(run?.ticket)
      case 'crashed':
      case 'stopped': return state
      default: return state satisfies never
    }
  }

  #title({ name, workers, costToday, costTotal }: SquadOverview, width: number): string[] {
    const working = workers.filter(({ run, isActive }) => isActive && run?.ticket).length
    const starts = workers.flatMap(({ run, isActive }) => (isActive && run ? [run.started] : [])).sort()
    const time = starts[0] === undefined ? [] : [ScreenText.since(starts[0])]
    const facts = [`${working} of ${workers.length} working`, ...time, `today ${ScreenText.cost(costToday)}`, `all time ${ScreenText.cost(costTotal)}`]
    return ScreenText.flow([styleText('bold', name ?? 'workers without a squad'), ...facts], width)
  }

  #waiting(tickets: readonly WaitingTicket[], width: number, selected: string): string[] {
    if (tickets.length === 0) return []
    const lines = ScreenText.table(tickets.map(({ id, title, reason, agent, since }) => [id, title, WAITING_TEXTS[reason], agent ?? '', since === undefined ? '' : ScreenText.since(since)]), width - SELECTED.length, 1)
    const entries = tickets.flatMap((ticket, index) => {
      const isSelected = SquadView.ticketKey(ticket) === selected
      const message = isSelected && ticket.message ? ScreenText.wrap(ticket.message, width - 6, MAX_MESSAGE_ROWS).map((line) => `      ${line}`) : []
      return [this.#line(lines[index] ?? '', isSelected, 'yellow'), ...message]
    })
    return [styleText(['bold', 'yellow'], 'NEEDS YOU'), ...entries, '']
  }

  #workers(workers: readonly WorkerOverview[], width: number, selected: string): string[] {
    const head = ['WORKERS', 'MODEL', 'TICKET', 'DOING', 'TIME', 'COST']
    const [title = '', ...lines] = ScreenText.table([head, ...workers.map((worker) => this.#workerCells(worker))], width - SELECTED.length, 3)
    return [`  ${styleText('bold', title)}`, ...workers.map((worker, index) => this.#line(lines[index] ?? '', SquadView.workerKey(worker) === selected, this.#colour(worker)))]
  }

  /** With a ticket, the time and the cost are of the ticket. Without one, they are of the present state and of the run. */
  #workerCells(worker: WorkerOverview): string[] {
    const { agent, model, run, isActive, cost, ticketCost } = worker
    const ticket = run?.ticket
    const start = ticket?.started ?? run?.phase_since
    const time = isActive && start !== undefined ? ScreenText.since(start) : '-'
    return [agent, model.replace(/^.*\//, '').replace(/^claude-/, ''), ticket?.id ?? '-', SquadView.activity(worker), time, ScreenText.cost(ticketCost ?? cost)]
  }

  #colour({ state }: WorkerOverview): LineColour {
    if (state === 'crashed' || state === 'failed') return 'red'
    return state === 'stopped' ? 'gray' : 'reset'
  }

  #line(text: string, isSelected: boolean, colour: LineColour): string {
    return styleText(isSelected ? ['inverse', colour] : colour, `${isSelected ? SELECTED : '  '}${text}`)
  }

  static #queueText({ state, blocked_by }: QueuedTicket): string {
    if (state === 'blocked') return blocked_by.length === 0 ? 'blocked' : `after ${blocked_by.join(', ')}`
    return state === 'unreleased' ? 'not released' : 'ready'
  }

  static #agentActivity(ticket: RunningTicket | undefined): string {
    if (!ticket) return 'works'
    const { checking_since, recent } = ticket.activity
    if (checking_since !== undefined) return `runs the checks ${ScreenText.since(checking_since)}`
    const last = recent.at(-1)
    if (!last) return `thinks ${ScreenText.since(ticket.started)}`
    if (last.seconds === undefined) return `${last.tool} ${last.target} ${ScreenText.since(last.time)}`
    return `thinks ${ScreenText.duration((Date.now() - Date.parse(last.time)) / 1000 - last.seconds)}`
  }
}
