import type { Escalation } from './worker.ts'

export interface Ticket {
  id: string
  title: string
  prompt: string
  metadata: Record<string, unknown>
  /** How often an agent took this ticket since a person last cleared its flag. Only `max_turns` needs it. */
  turns?: number
}

export interface Completion {
  ticket: string
  report: string
  commit?: string
}

export interface Failure {
  ticket: string
  /** Why the ticket is not complete, for the person or the agent that reads the board. */
  message: string
  /** The last message of the agent. */
  report: string
  /** The local branch that has the unfinished changes. */
  branch?: string
  /** "retry": the ticket has no defect, for example when a person stopped the worker. It goes back to the queue. */
  action: FailureAction
  /** The new owner. An escalation without it waits for any person. */
  escalate?: Escalation
}

export type FailureAction = 'escalate' | 'retry'
