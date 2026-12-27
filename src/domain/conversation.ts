/** The folder of the index, from the project folder. The tool writes it, so no guardrail protects it. */
export const CONVERSATIONS_FOLDER = '.asm/conversations'

/** One conversation of OpenCode: the main agent and its sub-agents. */
export interface Conversation {
  /** The id of the session in OpenCode. */
  id: string
  title?: string
  synopsis?: string
  /** The ids of the issues on the board. In the log of a session, a text can only look like an id. */
  issues?: string[]
  documents: DocumentLists
}

/** The files that the tools of the agent used. A path in the project is relative. */
export interface DocumentLists {
  read: string[]
  changed: string[]
}
