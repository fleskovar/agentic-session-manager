import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Declaration } from '../domain/declaration.ts'
import { ALLOW, block, type GuardrailResult } from '../domain/guardrail.ts'

const FILE = 'declaration.json'
const MAX_REMINDERS = 3
const REMINDER = 'You stopped, but you did not declare a result for this ticket. Nobody answers your messages. If the work is complete, call `complete_ticket`. If you cannot complete it, call `ask_for_help`. If you have work to do, continue.'

interface DeclarationState {
  declaration?: Declaration
  reminders: number
}

/**
 * Keeps the result that the agent declares for a ticket, and reminds an agent that stops without one. The plugin writes
 * it, and the tool reads it after OpenCode ends.
 */
export class TicketDeclaration {
  readonly #folder: string
  readonly #state: DeclarationState

  static read(folder: string): Declaration | undefined {
    return new TicketDeclaration(folder).#state.declaration
  }

  constructor(folder: string) {
    this.#folder = folder
    const file = join(folder, FILE)
    this.#state = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as DeclarationState) : { reminders: 0 }
  }

  complete(report: string, assumptions: string[]): void {
    this.#save({ declaration: { kind: 'complete', report, assumptions } })
  }

  requestHelp(reason: string): void {
    this.#save({ declaration: { kind: 'help', reason } })
  }

  /** The work is not complete, so the stop guardrails must not check it. */
  isHelpRequest(): boolean {
    return this.#state.declaration?.kind === 'help'
  }

  /** Blocks with a reminder when the agent stops without a result. After the last reminder, the session can end. */
  next(): GuardrailResult {
    if (this.#state.declaration || this.#state.reminders === MAX_REMINDERS) return ALLOW
    this.#save({ reminders: this.#state.reminders + 1 })
    return block(REMINDER)
  }

  /** The work changes again, so the earlier result is not valid. */
  reopen(): void {
    this.#save({ declaration: undefined })
  }

  #save(changes: Partial<DeclarationState>): void {
    Object.assign(this.#state, changes)
    writeFileSync(join(this.#folder, FILE), JSON.stringify(this.#state))
  }
}
