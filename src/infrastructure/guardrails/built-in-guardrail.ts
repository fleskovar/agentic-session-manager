import { z } from 'zod'
import type { GuardrailAnswer, GuardrailContext, GuardrailDependencies, GuardrailEvent, Hook } from '../../domain/guardrail.ts'

/** The time limit of a command in guardrail.yml. */
export const seconds = z.number().positive().describe('The time limit of each command in seconds. The default is 300.')

/** A guardrail that comes with the tool. */
export abstract class BuiltInGuardrail {
  /** The keys that "options" can have in guardrail.yml. */
  abstract readonly options: z.ZodType<Record<string, unknown>>
  /** The hooks that the guardrail needs. Without them, the user selects the hooks with "on". */
  readonly hooks?: Hook[]

  abstract check(event: GuardrailEvent, context: GuardrailContext): GuardrailAnswer

  /** The packages that the guardrail needs with these options. */
  dependencies(_options: Record<string, unknown>): GuardrailDependencies {
    return { python: [], npm: [] }
  }
}
