import type { GuardrailChanges } from './guardrail.ts'
import type { SessionOverrides } from './session.ts'

/** The content of a worker file. The times are in milliseconds. */
export interface WorkerConfig {
  session_type: string
  identity: string
  provider: ProviderCommand
  poll_interval: number
  idle_timeout: number
  ticket_timeout: number
  /** In US dollars, for all sessions of one run of the worker. */
  max_cost?: number
  /** How often agents can take one ticket before a person must look at it. */
  max_turns?: number
  commit: boolean
  escalate?: Escalation
  guardrails: GuardrailChanges
  route: Route[]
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
