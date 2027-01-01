import { styleText } from 'node:util'
import type { SquadOverview, WorkerOverview } from '../application/overview.ts'
import type { RecentCall } from '../domain/session.ts'
import type { BlockedCheck, ChangedFile, RunningTicket } from '../domain/worker-run.ts'
import { ScreenText, type ScreenSize } from './screen-text.ts'
import { SquadView } from './squad-view.ts'

const MAX_MESSAGE_ROWS = 5
const MIN_ROWS = 3

/** Draws one worker. */
export class WorkerView {
  render(worker: WorkerOverview, { completed, upcoming }: SquadOverview, { width, rows }: ScreenSize): string[] {
    const ticket = worker.run?.ticket
    const top = [...this.#title(worker, width), '', ...(ticket ? this.#ticket(worker, ticket, width) : [SquadView.activity(worker)]), '']
    const half = Math.floor((width - 2) / 2)
    const space = Math.max(MIN_ROWS, Math.floor((rows - top.length - 3) / (ticket ? 2 : 1)))
    const progress = ticket
      ? [...ScreenText.sideBySide(
          [styleText('bold', 'ACTIVITY'), ...this.#calls(ticket.activity.recent.toReversed().slice(0, space), half)],
          [styleText('bold', 'CHANGED FILES'), ...this.#files(ticket.changes, half, space)],
          width,
        ), '']
      : []
    const names = new Set([worker.agent, worker.role].flatMap((name) => name?.toLowerCase() ?? []))
    const own = completed.filter(({ agents }) => agents.includes(worker.agent)).slice(0, space)
    const next = upcoming.filter(({ assignee }) => assignee !== undefined && names.has(assignee.toLowerCase())).slice(0, space)
    return [...top, ...progress, ...ScreenText.sideBySide(
      [styleText('bold', 'COMPLETED'), ...SquadView.completed(own, half)],
      [styleText('bold', 'UPCOMING'), ...SquadView.upcoming(next, half)],
      width,
    )]
  }

  #title({ agent, copy_of, session_type, model, run, isActive, cost }: WorkerOverview, width: number): string[] {
    const name = copy_of === undefined ? agent : `${agent} (a copy of ${copy_of})`
    const time = isActive && run ? [`run ${ScreenText.since(run.started)}`] : []
    return ScreenText.flow([styleText('bold', name), session_type, model, ...time, ScreenText.cost(cost)], width)
  }

  #ticket({ state, ticketCost, cost }: WorkerOverview, ticket: RunningTicket, width: number): string[] {
    const { id, title, started, attempt, start, activity, checks } = ticket
    const facts = [state, ScreenText.since(started), ScreenText.cost(ticketCost ?? cost), `attempt ${attempt}`, ...(start.branch ? [start.branch] : [])]
    const message = activity.report ? ScreenText.wrap(activity.report, width, MAX_MESSAGE_ROWS) : ['none']
    return [
      ...ScreenText.flow([styleText('bold', `${ScreenText.plain(id)} ${ScreenText.plain(title)}`), ...facts], width),
      '',
      styleText('bold', 'LAST MESSAGE'),
      ...message,
      ...checks.flatMap((check) => this.#check(check, width)),
    ]
  }

  #check({ name, blocks, reason }: BlockedCheck, width: number): string[] {
    const text = `CHECK ${name} blocked ${ScreenText.count(blocks, 'time')}${reason ? `: ${reason}` : ''}`
    return ScreenText.wrap(text, width, 2).map((line) => styleText('yellow', line))
  }

  #calls(calls: readonly RecentCall[], width: number): string[] {
    if (calls.length === 0) return ['none']
    return ScreenText.table(calls.map(({ time, tool, target, seconds }) => [
      new Date(time).toLocaleTimeString('en-GB'),
      tool,
      target,
      seconds === undefined ? `${ScreenText.since(time)}…` : ScreenText.duration(seconds),
    ]), width, 2)
  }

  #files(files: readonly ChangedFile[], width: number, space: number): string[] {
    if (files.length === 0) return ['none']
    const shown = files.length > space ? files.slice(0, space - 1) : files
    const rest = files.length - shown.length
    const lines = ScreenText.table(shown.map(({ status, path, added, deleted }) => [status, path, `+${added} -${deleted}`]), width, 1)
    return rest === 0 ? lines : [...lines, `and ${ScreenText.count(rest, 'more file')}`]
  }
}
