import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { readYaml, sessionOverrides, UserError, type SessionOverrides } from '../config.ts'
import type { GuardrailChanges } from '../guardrails/config.ts'

const WORKERS = '.agent_sessions/workers'
const MILLISECONDS = { s: 1000, m: 60_000, h: 3_600_000 }

/** Milliseconds, from a text such as "30s", "30m" or "1h". */
const duration = z.string().regex(/^[1-9]\d*[smh]$/, 'use a number and a unit, for example 30s, 30m or 1h')
  .transform((text) => Number(text.slice(0, -1)) * MILLISECONDS[text.at(-1) as keyof typeof MILLISECONDS])

const escalation = z.strictObject({
  /** The agent or the person that receives the ticket, in the terms of the provider. */
  to: z.string(),
  kind: z.enum(['agent', 'person']),
  support_ticket: z.boolean().default(false),
})

const workerFile = z.strictObject({
  session_type: z.string(),
  identity: z.string(),
  provider: z.strictObject({ command: z.array(z.string()).min(1), options: z.record(z.string(), z.unknown()).default({}) }),
  poll_interval: duration.prefault('30s'),
  idle_timeout: duration.prefault('30m'),
  ticket_timeout: duration.prefault('60m'),
  max_cost: z.number().positive().optional(),
  max_turns: z.number().int().positive().optional(),
  commit: z.boolean().default(true),
  escalate: escalation.optional(),
  guardrails: z.strictObject({ disable: z.array(z.string()).default([]), enable: z.array(z.string()).default([]) }).prefault({}),
  route: z.array(z.strictObject({
    when: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    set: sessionOverrides,
  })).default([]),
}).refine(({ identity, escalate }) => escalate?.to !== identity || escalate.support_ticket, {
  path: ['escalate', 'to'],
  message: 'use a different agent or person than "identity". Otherwise the worker gets the same ticket again.',
})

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

/** `nameOrFile` is a name in the workers folder of the project, or the path of a file. */
export function loadWorker(project: string, nameOrFile: string): WorkerConfig {
  const file = [resolve(nameOrFile), join(project, WORKERS, `${nameOrFile}.yml`)].find(existsSync)
  if (!file) throw new UserError(`The worker "${nameOrFile}" does not exist, as a file or in ${WORKERS}.`)
  return readYaml(file, workerFile)
}
