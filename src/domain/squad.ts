import type { WorkerSettings } from './worker.ts'

/** The content of a file <name>.squad.yml. */
export interface Squad {
  readonly name: string
  description: string
  /** The board of all agents of the squad. */
  board?: string
  /** The key is the name of the agent. */
  agents: Record<string, SquadAgent>
}

/** One agent of a squad. Its name is its identity on the board and the name of its worktree. */
export interface SquadAgent extends WorkerSettings {
  /** The role on the board. A ticket with this assignee goes to a free agent with the role. */
  role?: string
  /** The work of this agent. The board shows it, so that the supervisor can select an agent. */
  description?: string
  /** Another agent of the squad, or a person on the board. */
  escalate?: string
}
