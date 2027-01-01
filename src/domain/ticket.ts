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

/** The state of the project before a ticket. */
export interface StartState {
  commit: string
  branch?: string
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
  /** Why the ticket waits for a person. The default is "help". */
  reason?: WaitReason
  /** The agent is temporary, so its role gets a returned ticket. */
  to_role?: boolean
}

/** "paused": a person stopped the work, and decides when it continues. */
export type WaitReason = 'help' | 'paused'

/** Returns a ticket that waits for a person to the queue. */
export interface TicketRelease {
  ticket: string
  /** For the next agent. */
  message?: string
}

/** A ticket that an agent did not start. */
export interface QueuedTicket {
  id: string
  title: string
  /** The agent or the role that gets the ticket, by its name. */
  assignee?: string
  state: QueueState
  /** The tickets that must close first. */
  blocked_by: string[]
}

/** "unreleased": a person must first move the ticket to the queue. */
export type QueueState = 'ready' | 'blocked' | 'unreleased' | 'waits_for_person'

export type FailureAction = 'escalate' | 'retry'

/** A queue of tickets. The worker is on one side, and a board is on the other side. */
export interface TicketProvider {
  /** Takes the next ticket. It returns null when the queue has no ticket. */
  next(): Promise<Ticket | null>
  complete(completion: Completion): Promise<void>
  fail(failure: Failure): Promise<void>
  /** The tickets in the order in which the agents will probably take them. Optional for a provider command. */
  list(): Promise<QueuedTicket[]>
  /** Optional for a provider command. */
  release(release: TicketRelease): Promise<void>
}
