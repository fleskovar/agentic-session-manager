import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { UserError } from '../../domain/user-error.ts'
import type { WorkerConfig } from '../../domain/worker.ts'
import { duration } from '../duration.ts'
import { boardPath, controlSettings, loadModelAliases, readYaml, sessionOverrides } from '../settings.ts'

export const WORKERS = '.asm/workers'

const escalation = z.strictObject({
  /** The agent or the person that receives the ticket, in the terms of the provider. */
  to: z.string(),
  kind: z.enum(['agent', 'person']),
  support_ticket: z.boolean().default(false),
})

/** The earlier version of this tool had the name "agent". */
const providerCommand = z.array(z.string()).min(1).refine(([program]) => program !== 'agent', 'the command "agent" is now "asm". Write [asm, provider, lpm].')

/** The keys of a worker file that an agent of a squad also has. */
export const workerSettings = controlSettings.extend({
  session_type: z.string(),
  provider: z.strictObject({ command: providerCommand, options: z.record(z.string(), z.unknown()).default({}) }),
  poll_interval: duration.prefault('30s'),
  idle_timeout: duration.prefault('30m'),
  ticket_timeout: duration.prefault('60m'),
  max_cost: z.number().positive().optional(),
  max_turns: z.number().int().positive().optional(),
  commit: z.boolean().default(true),
  guardrails: z.strictObject({ disable: z.array(z.string()).default([]), enable: z.array(z.string()).default([]) }).prefault({}),
  route: z.array(z.strictObject({
    when: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    // The ticket comes from the board of the worker, so its session must use the same one.
    set: sessionOverrides.refine((settings) => settings.board === undefined, { path: ['board'], message: 'a route cannot change the board.' }),
  })).default([]),
})

const workerFile = workerSettings.extend({
  identity: z.string(),
  escalate: escalation.optional(),
  board: boardPath.optional(),
}).refine(({ identity, escalate }) => escalate?.to !== identity || escalate.support_ticket, {
  path: ['escalate', 'to'],
  message: 'use a different agent or person than "identity". Otherwise the worker gets the same ticket again.',
})

/** `nameOrFile` is a name in the workers folder of the project, or the path of a file. */
export function loadWorker(project: string, nameOrFile: string): WorkerConfig {
  const file = [resolve(nameOrFile), join(project, WORKERS, `${nameOrFile}.yml`)].find(existsSync)
  if (!file) throw new UserError(`The worker "${nameOrFile}" does not exist, as a file or in ${WORKERS}.`)
  const worker = readYaml(file, workerFile)
  return { ...worker, route: loadModelAliases(project).applyToRoutes(worker.route, file) }
}
