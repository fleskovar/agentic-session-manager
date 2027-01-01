/** One session of one agent on a ticket. */
export interface TicketAttempt {
  /** The end, in ISO 8601 format. */
  time: string
  ticket: string
  title: string
  squad?: string
  agent: string
  /** The id of the run of the worker. */
  run: string
  session_type: string
  model: string
  seconds: number
  /** In US dollars. */
  cost: number
  /** False when OpenCode has no price for the model. */
  has_price: boolean
  result: AttemptResult
  /** Why the ticket is not complete. */
  message?: string
  /** True when the ticket waits until a person decides. */
  needs_person: boolean
  saved?: SavedWork
}

/** "returned": the ticket is in the queue again. */
export type AttemptResult = 'done' | 'escalated' | 'returned' | 'parked' | 'killed'

/** The unfinished work that the next agent continues. */
export interface SavedWork {
  /** Nothing when no file changed. */
  branch?: string
  /** The handover note of the agent. */
  note?: string
}
