/** The agent says that the work on its ticket is complete. */
export interface CompletedTicket {
  kind: 'complete'
  report: string
  /** What the agent decided without a person. */
  assumptions: string[]
}

/** The agent says that it cannot do the work. */
export interface HelpRequest {
  kind: 'help'
  reason: string
}

/** The agent says that it stopped at a clean point, because a person asked for it. */
export interface ParkedTicket {
  kind: 'park'
  /** What is done, what is open, and the next step. */
  note: string
}

/** The result that the agent declares for a ticket. */
export type Declaration = CompletedTicket | HelpRequest | ParkedTicket
