/** A text for the agent. */
export interface AgentMessage {
  kind: 'message'
  text: string
  /** Stops the present command of the agent first. */
  interrupt: boolean
}

/** Ends the run of a worker. */
export interface StopRequest {
  kind: 'stop'
  mode: StopMode
}

/** What a person asks a worker to do. */
export type WorkerCommand = AgentMessage | StopRequest

/**
 * "finish": the worker completes its ticket first. "park": the agent writes a handover note and stops. "kill": the agent
 * stops immediately.
 */
export type StopMode = 'finish' | 'park' | 'kill'
