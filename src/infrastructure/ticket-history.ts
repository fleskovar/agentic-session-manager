import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { SavedWork, TicketAttempt } from '../domain/attempt.ts'
import type { WorkerRun } from '../domain/worker-run.ts'
import { hasPrice, totalUsage } from './opencode/activity.ts'
import { projectStateFolder } from './state.ts'

/** A person returned the ticket to the queue. */
interface ReleasedTicket {
  released: string
}

/** How the attempt ended. */
export type AttemptEnd = Pick<TicketAttempt, 'result' | 'message' | 'needs_person' | 'saved'>

type HistoryLine = TicketAttempt | ReleasedTicket

/** The attempts of all tickets of a project, in one file with one line for each attempt. */
export class TicketHistory {
  readonly #file: string
  #lines: HistoryLine[] = []
  /** The size of the file when this object read it. */
  #size = 0

  /** `project` is the project folder in the main checkout. */
  constructor(project: string) {
    this.#file = join(projectStateFolder(project), 'attempts.jsonl')
  }

  /** Adds the attempt of the ticket that the run has now. */
  record({ id, squad, agent, session_type, model, ticket }: WorkerRun, end: AttemptEnd): void {
    if (!ticket) return
    const now = Date.now()
    this.#append({
      time: new Date(now).toISOString(),
      ticket: ticket.id, title: ticket.title, squad, agent, run: id, session_type, model,
      seconds: Math.round((now - Date.parse(ticket.started)) / 1000),
      cost: totalUsage(ticket.activity, 'cost'),
      has_price: hasPrice(ticket.activity),
      ...end,
    })
  }

  /** The ticket does not wait for a person now. */
  release(ticket: string): void {
    this.#append({ released: ticket })
  }

  /** The oldest attempt is the first. */
  attempts(): TicketAttempt[] {
    return this.#read().filter((line) => 'ticket' in line)
  }

  /** The last attempt of each ticket that waits for a person. */
  waiting(): TicketAttempt[] {
    const last = new Map<string, HistoryLine>()
    for (const line of this.#read()) last.set('ticket' in line ? line.ticket : line.released, line)
    return [...last.values()].filter((line) => 'ticket' in line).filter(({ needs_person }) => needs_person)
  }

  /** The unfinished work of the last attempt. */
  savedWork(ticket: string): SavedWork | undefined {
    return this.attempts().findLast((attempt) => attempt.ticket === ticket)?.saved
  }

  /** One short line in one call, so workers that write at the same time do not mix their lines. */
  #append(line: HistoryLine): void {
    appendFileSync(this.#file, `${JSON.stringify(line)}\n`)
  }

  // ponytail: reads the full file after each change. Read only the new lines when a project has 100 000 attempts.
  #read(): HistoryLine[] {
    if (!existsSync(this.#file)) return []
    const { size } = statSync(this.#file)
    if (size !== this.#size) this.#lines = readFileSync(this.#file, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line) as HistoryLine)
    this.#size = size
    return this.#lines
  }
}
