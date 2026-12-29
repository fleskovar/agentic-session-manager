import { PERMISSION_MODES, type PermissionMode } from '../domain/control.ts'
import { ModeRules, type PermissionCall } from '../domain/mode-rules.ts'
import type { PermissionEffect, PermissionRule } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'

export interface GateSettings {
  /** The mode at the start of the session. */
  mode: PermissionMode
  /** False when nobody can approve a call. */
  isAttended: boolean
  /** The rules of the session type. They have priority over the mode. */
  rules: PermissionRule[]
}

/** What OpenCode must do with a call. */
export interface PermissionAnswer {
  effect: PermissionEffect
  /** The reason of a refusal, for the agent. */
  message?: string
}

/** Answers each permission question of OpenCode with the permission mode of the session. */
export class PermissionGate {
  readonly #isAttended: boolean
  readonly #rules: ModeRules
  #mode: PermissionMode

  constructor({ mode, isAttended, rules }: GateSettings) {
    this.#mode = mode
    this.#isAttended = isAttended
    this.#rules = new ModeRules(rules)
  }

  evaluate(call: PermissionCall): PermissionAnswer {
    const effect = this.#rules.decide(this.#mode, call)
    const refusal = `The permission mode "${this.#mode}" refuses this call: ${call.action} ${call.resources.join(', ')}.`
    if (effect === 'deny') return { effect, message: `${refusal} In this mode, only read and search. Give the plan in your last message.` }
    if (effect === 'allow' || this.#isAttended) return { effect }
    if (this.#mode === 'allow_all') return { effect: 'allow' }
    return { effect: 'deny', message: `${refusal} It needs an approval, and nobody is present to give it. Do the work in a different way.` }
  }

  /** For the command /mode. Returns the message for the person and the agent. */
  setMode(text: string): string {
    const mode = PERMISSION_MODES.find((name) => name === text.trim())
    if (!mode) throw new UserError(`The permission mode "${text.trim()}" does not exist. The present mode is "${this.#mode}". Use /mode with one of these values: ${PERMISSION_MODES.join(', ')}.`)
    this.#mode = mode
    return `The permission mode is now "${mode}".`
  }
}
