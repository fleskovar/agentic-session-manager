import type { ControlSettings } from './control.ts'
import type { GuardrailChanges } from './guardrail.ts'
import type { SessionOverrides } from './session.ts'

/** The part of a worker file that a person decides. */
export interface WorkerBasics {
  session_type: string
  /** The id of the agent on the board. */
  identity: string
  /** In US dollars, for all sessions of one run of the worker. */
  max_cost?: number
  escalate?: Escalation
}

/** What a worker does, and its limits. A worker file and an agent of a squad have these keys. The times are in milliseconds. */
export interface WorkerSettings extends ControlSettings {
  session_type: string
  /** In US dollars, for all sessions of one run of the worker. */
  max_cost?: number
  provider: ProviderCommand
  poll_interval: number
  idle_timeout: number
  ticket_timeout: number
  /** How often agents can take one ticket before a person must look at it. */
  max_turns?: number
  commit: boolean
  guardrails: GuardrailChanges
  route: Route[]
}

/** The content of a worker file. */
export interface WorkerConfig extends WorkerSettings {
  /** The id of the agent on the board. */
  identity: string
  escalate?: Escalation
  /** The board with the tickets. It has priority over the board of the session type. */
  board?: string
}

export interface ProviderCommand {
  command: string[]
  options: Record<string, unknown>
}

export interface Escalation {
  to: string
  kind: OwnerKind
  support_ticket: boolean
}

export type OwnerKind = 'agent' | 'person'

/** Changes the session settings for the tickets that match. */
export interface Route {
  when: Record<string, string | number | boolean>
  set: SessionOverrides
}
