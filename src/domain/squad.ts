import type { ControlSettings } from './control.ts'
import type { WorkerSettings } from './worker.ts'

/** The content of a file <name>.squad.yml. An agent without a control setting uses the one of the squad. */
export interface Squad extends ControlSettings {
  readonly name: string
  description: string
  /** The board of all agents of the squad. */
  board?: string
  /** The key is the name of the agent. */
  agents: Record<string, SquadAgent>
}

/** How a run names its agent. */
export interface SquadMember {
  squad: string
  /** The name of the agent, or of its temporary copy. */
  agent: string
  role?: string
  /** The agent whose settings a temporary copy uses. */
  copy_of?: string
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
