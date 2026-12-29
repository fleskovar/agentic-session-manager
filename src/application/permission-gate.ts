import { NO_APPROVAL_MODEL, PERMISSION_MODES, type PermissionMode } from '../domain/control.ts'
import { ModeRules, type PermissionCall } from '../domain/mode-rules.ts'
import type { PermissionEffect, PermissionRule } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import type { ApprovalJudge } from '../infrastructure/opencode/approval-judge.ts'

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
  /** The reason of a refusal, for the agent or for the person who gets the question. */
  message?: string
}

/** Gives the requests of the person, or the ticket. Only a judgement needs it. */
export type ReadTask = () => Promise<string>

/** Answers each permission question of OpenCode with the permission mode of the session. */
export class PermissionGate {
  readonly #isAttended: boolean
  readonly #rules: ModeRules
  /** Only the mode "auto" needs it. */
  readonly #judge?: ApprovalJudge
  #mode: PermissionMode

  constructor({ mode, isAttended, rules }: GateSettings, judge?: ApprovalJudge) {
    this.#mode = mode
    this.#isAttended = isAttended
    this.#rules = new ModeRules(rules)
    this.#judge = judge
  }

  async evaluate(call: PermissionCall, readTask: ReadTask): Promise<PermissionAnswer> {
    const decision = this.#rules.decide(this.#mode, call)
    if (decision === 'allow') return { effect: decision }
    if (decision === 'deny') return { effect: decision, message: `${this.#refusal(call)} In this mode, only read and search. Give the plan in your last message.` }
    if (decision === 'judge') return this.#judgeCall(call, readTask)
    if (this.#isAttended) return { effect: decision }
    if (this.#mode === 'allow_all') return { effect: 'allow' }
    return { effect: 'deny', message: `${this.#refusal(call)} It needs an approval, and nobody is present to give it. Do the work in a different way.` }
  }

  /** For the command /mode. Returns the message for the person and the agent. */
  setMode(text: string): string {
    const mode = PERMISSION_MODES.find((name) => name === text.trim())
    if (!mode) throw new UserError(`The permission mode "${text.trim()}" does not exist. The present mode is "${this.#mode}". Use /mode with one of these values: ${PERMISSION_MODES.join(', ')}.`)
    if (mode === 'auto' && !this.#judge) throw new UserError(NO_APPROVAL_MODEL)
    this.#mode = mode
    return `The permission mode is now "${mode}".`
  }

  /** After a refusal of the model, a person decides. With nobody present, the agent gets the reason. */
  async #judgeCall(call: PermissionCall, readTask: ReadTask): Promise<PermissionAnswer> {
    // The start of a session and /mode check that "auto" has a model.
    const { isApproved, reason } = (await this.#judge?.judge(await readTask(), call)) ?? { isApproved: false, reason: NO_APPROVAL_MODEL }
    if (isApproved) return { effect: 'allow' }
    if (this.#isAttended) return { effect: 'ask', message: `The approval model refused this call: ${this.#describe(call)}. Reason: ${reason} The person decides.` }
    return { effect: 'deny', message: `${this.#refusal(call)} Reason: ${reason} Do the work in a different way.` }
  }

  #refusal(call: PermissionCall): string {
    return `The permission mode "${this.#mode}" refuses this call: ${this.#describe(call)}.`
  }

  #describe({ action, resources }: PermissionCall): string {
    return `${action} ${resources.join(', ')}`
  }
}
