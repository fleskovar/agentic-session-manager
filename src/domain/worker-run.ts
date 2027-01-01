import type { SavedWork } from './attempt.ts'
import type { Activity } from './session.ts'
import type { StartState } from './ticket.ts'
import type { ProviderCommand } from './worker.ts'

/** What a worker does now. */
export type WorkerPhase = 'starting' | 'waiting' | 'setup' | 'working' | 'parking' | 'saving' | 'stopped'

/** The state of one run of a worker. The worker writes it, and the cockpit reads it. The times are in ISO 8601 format. */
export interface WorkerRun {
  id: string
  /** The name of the agent in the squad file, or of the worker file. */
  agent: string
  squad?: string
  role?: string
  /** The agent whose settings this temporary copy uses. */
  copy_of?: string
  session_type: string
  model: string
  /** The folder where the agent works. */
  folder: string
  pid?: number
  started: string
  phase: WorkerPhase
  phase_since: string
  /** How to reach the queue of this worker. */
  queue?: QueueAccess
  ticket?: RunningTicket
  /** In US dollars, for the completed sessions of this run. */
  cost: number
  /** False when OpenCode has no price for the model. */
  has_price: boolean
  /** A run that ended without it crashed. */
  exit_code?: number
}

/** What a process needs to call the provider of a worker. */
export interface QueueAccess {
  /** The folder where the provider command runs. */
  folder: string
  /** The value of LPM_BOARD_PATH for the command. */
  board?: string
  /** The id of the agent on the board. */
  identity: string
  provider: ProviderCommand
}

/** The ticket that a worker has now. */
export interface RunningTicket {
  id: string
  title: string
  started: string
  /** 1 for the first session about this ticket. */
  attempt: number
  /** The state before the work of the agent. A save after a crash needs it. */
  start: StartState
  /** The state before the worker selected the branch of the ticket. */
  home: StartState
  activity: Activity
  changes: ChangedFile[]
  checks: BlockedCheck[]
  /** The work that a recovery after a crash saved already. */
  saved?: SavedWork
}

/** A file that the agent changed. */
export interface ChangedFile {
  path: string
  /** The letter of git: A, M, D or T. */
  status: string
  added: number
  deleted: number
}

/** A guardrail that blocked the agent during this session. */
export interface BlockedCheck {
  name: string
  blocks: number
  /** Only when the last check of the work failed. */
  reason?: string
}
