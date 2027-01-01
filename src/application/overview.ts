import type { AttemptResult } from '../domain/attempt.ts'
import type { QueuedTicket } from '../domain/ticket.ts'
import type { WorkerPhase, WorkerRun } from '../domain/worker-run.ts'

/** All that the cockpit shows at one moment. */
export interface Overview {
  /** The workers that belong to no squad are one entry without a name. */
  squads: SquadOverview[]
}

export interface SquadOverview {
  name?: string
  workers: WorkerOverview[]
  needsPerson: WaitingTicket[]
  /** The newest is the first. */
  completed: TicketTotal[]
  /** In the order in which the agents will probably take them. */
  upcoming: QueuedTicket[]
  /** Why the list of the upcoming tickets is not complete. */
  queueProblem?: string
  costToday: Cost
  costTotal: Cost
}

/** "crashed": the process ended without a result. "failed": the worker stopped with an error. */
export type WorkerState = WorkerPhase | 'crashed' | 'failed'

export interface WorkerOverview {
  agent: string
  role?: string
  copy_of?: string
  session_type: string
  model: string
  state: WorkerState
  /** True while the process of the worker is alive. */
  isActive: boolean
  /** Nothing when the agent never ran. */
  run?: WorkerRun
  /** Of the run, with the session that is active now. */
  cost: Cost
  /** Of the session that is active now. */
  ticketCost?: Cost
}

/** An amount in US dollars. */
export interface Cost {
  amount: number
  /** False when a part of the work used a model without a price. */
  isComplete: boolean
}

/** A ticket that waits for a decision of the person. */
export interface WaitingTicket {
  id: string
  title: string
  reason: AttemptResult | 'crashed' | 'flagged'
  agent?: string
  /** What the agent or the worker said last. */
  message?: string
  since?: string
}

/** The sum of all attempts of a ticket, by all agents. */
export interface TicketTotal {
  id: string
  title: string
  result: AttemptResult
  attempts: number
  agents: string[]
  seconds: number
  cost: Cost
}
