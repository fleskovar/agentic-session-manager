/** How a process of this tool reaches the private server of OpenCode that has the conversation of a ticket. */
export interface AgentConnection {
  /** An address of this computer. */
  url: string
  password: string
  /** The id of the conversation. */
  conversation: string
}
