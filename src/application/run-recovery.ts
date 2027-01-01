import { hasPrice, totalUsage } from '../infrastructure/opencode/activity.ts'
import { Repository } from '../infrastructure/repository.ts'
import type { RunFolder } from '../infrastructure/run-folder.ts'
import { TicketHistory } from '../infrastructure/ticket-history.ts'
import { Provider } from '../infrastructure/tickets/provider.ts'

const MESSAGES = {
  returned: 'The process of the worker stopped without a result.',
  killed: 'A person stopped the agent immediately. The worker did not answer, so its process ended too.',
}

/** Does the last steps of a run whose process is dead: it saves the work and tells the provider. */
export class RunRecovery {
  readonly #history: TicketHistory

  /** `project` is the project folder in the main checkout. */
  constructor(project: string) {
    this.#history = new TicketHistory(project)
  }

  /** "returned": the ticket goes back to the queue. "killed": it waits for a person. `text` is for the next agent. A second call continues after an error of the provider. */
  async recover(folder: RunFolder, result: 'returned' | 'killed', text?: string): Promise<void> {
    const run = folder.read()
    const { ticket, queue, cost, has_price } = run
    if (ticket && queue) {
      const message = [MESSAGES[result], ...(text ? [`Message from a person: ${text}`] : [])].join('\n\n')
      const repository = new Repository(run.folder)
      if (!ticket.saved) {
        repository.unlock()
        const branch = repository.saveAndRestore(ticket.start, ticket.id, `${ticket.id}: unfinished work`)
        ticket.saved = { ...this.#history.savedWork(ticket.id), ...(branch !== undefined && { branch }) }
        folder.write(run)
        this.#history.record(run, { result, message, needs_person: result === 'killed', saved: ticket.saved })
      }
      const failure = { ticket: ticket.id, message, report: ticket.activity.report, conversations: [], branch: ticket.saved.branch, to_role: run.copy_of !== undefined }
      // The cockpit uses the terminal, so the text of the command must not go there.
      await new Provider(queue, () => {}).fail(result === 'killed' ? { ...failure, action: 'escalate', reason: 'paused' } : { ...failure, action: 'retry' })
      if (repository.changes() === '') repository.goTo(ticket.home)
      run.cost = cost + totalUsage(ticket.activity, 'cost')
      run.has_price = has_price && hasPrice(ticket.activity)
    }
    folder.write({ ...run, phase: 'stopped', phase_since: new Date().toISOString(), ticket: undefined, exit_code: 1 })
  }
}
