import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Declaration } from '../domain/declaration.ts'
import { ALLOW, block, type GuardrailResult } from '../domain/guardrail.ts'
import { JsonFile } from '../infrastructure/json-file.ts'

const FILE = 'declaration.json'
/** While this file exists, a person is in the conversation. */
const ATTENDED = 'attended'
/** A person wants that the agent stops at a clean point. */
const PARK_REQUESTED = 'park-requested'
const MAX_REMINDERS = 3
const REMINDER = 'You stopped, but you did not declare a result for this ticket. Nobody answers your messages. If the work is complete, call `complete_ticket`. If you cannot complete it, call `ask_for_help`. If you have work to do, continue.'
const PARK_REMINDER = 'You stopped, but you did not call `park_ticket`. Call it now with a handover note, and then stop.'

/** The messages of the worker itself. The list of the messages from a person does not contain them. */
export const PARK_REQUEST = 'A person asks you to park this ticket. Do not complete it. Bring the work to a clean point in a few steps: finish or undo the change that you make now, and start nothing new. Then call the tool `park_ticket` with a handover note for the agent that continues later. After the call, stop.'
export const CONTINUE_REQUEST = 'The person left the conversation, and nobody answers your messages now. Continue the work on the ticket. When it is complete, call `complete_ticket`. If you cannot complete it, call `ask_for_help`.'

interface DeclarationState {
  declaration?: Declaration
  reminders: number
}

/**
 * Keeps the result that the agent declares for a ticket, and reminds an agent that stops without one. The plugin writes
 * it, and the worker reads it. In the other direction, the worker tells the plugin what a person does.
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

  park(note: string): void {
    if (!this.#isParkRequested()) throw new Error('Nobody asked you to park this ticket. Continue the work, or call `ask_for_help`.')
    this.#save({ declaration: { kind: 'park', note } })
  }

  /** The work is not complete, so the stop guardrails must not check it. */
  isPaused(): boolean {
    const { declaration } = this.#state
    return declaration === undefined ? this.#has(ATTENDED) || this.#isParkRequested() : declaration.kind !== 'complete'
  }

  /** Blocks with a reminder when the agent stops without a result. After the last reminder, the session can end. A person in the conversation answers the agent, so it gets no reminder. */
  next(): GuardrailResult {
    if (this.#state.declaration || this.#state.reminders === MAX_REMINDERS || this.#has(ATTENDED)) return ALLOW
    this.#save({ reminders: this.#state.reminders + 1 })
    return block(this.#isParkRequested() ? PARK_REMINDER : REMINDER)
  }

  /** For the worker, because the plugin writes the file in a different process. */
  hasResult(): boolean {
    return TicketDeclaration.read(this.#folder) !== undefined
  }

  /** For the worker: the agent can now call `park_ticket`. */
  requestPark(): void {
    writeFileSync(join(this.#folder, PARK_REQUESTED), '')
  }

  /** For the worker: tells if a person is in the conversation. */
  attend(isPresent: boolean): void {
    const file = join(this.#folder, ATTENDED)
    if (isPresent) writeFileSync(file, '')
    else rmSync(file, { force: true })
  }

  /** The work changes again, so the earlier result is not valid. */
  reopen(): void {
    this.#save({ declaration: undefined })
  }

  #save(changes: Partial<DeclarationState>): void {
    Object.assign(this.#state, changes)
    JsonFile.save(join(this.#folder, FILE), this.#state)
  }

  #isParkRequested(): boolean {
    return this.#has(PARK_REQUESTED)
  }

  #has(marker: string): boolean {
    return existsSync(join(this.#folder, marker))
  }
}
