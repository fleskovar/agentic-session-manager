import type { Escalation } from './worker.ts'

export interface Ticket {
  id: string
  title: string
  prompt: string
  metadata: Record<string, unknown>
  /** How often an agent took this ticket since a person last cleared its flag. Only `max_turns` needs it. */
  turns?: number
  /** Without it, the work stays on the branch of the worktree. */
  branch?: TicketBranch
}

/** The branch that gets the commits of a ticket. */
export interface TicketBranch {
  name: string
  /** A new branch starts from the last commit of this branch. */
  base: string
}

/** What the worker tells the provider about a ticket. */
export interface TicketReport {
  ticket: string
  /** The last message of the agent. */
  report: string
  /** The ids of the conversations about the ticket. The list is empty when no session started. */
  conversations: string[]
}

export interface Completion extends TicketReport {
  commit?: string
}

export interface Failure extends TicketReport {
  /** Why the ticket is not complete, for the person or the agent that reads the board. */
  message: string
  /** The local branch that has the unfinished changes. */
  branch?: string
  /** "retry": the ticket has no defect, for example when a person stopped the worker. It goes back to the queue. */
  action: FailureAction
  /** The new owner. An escalation without it waits for any person. */
  escalate?: Escalation
}

export type FailureAction = 'escalate' | 'retry'

/** A queue of tickets. The worker is on one side, and a board is on the other side. */
export interface TicketProvider {
  /** Takes the next ticket. It returns null when the queue has no ticket. */
  next(): Promise<Ticket | null>
  complete(completion: Completion): Promise<void>
  fail(failure: Failure): Promise<void>
}
