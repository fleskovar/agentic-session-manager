/** A person or an agent on the board. */
export interface TeamMember {
  id: string
  name: string
}

/** A member with its worker file. */
export interface SquadMember extends TeamMember {
  /** The name of the worker file, without ".yml". */
  worker: string
}
