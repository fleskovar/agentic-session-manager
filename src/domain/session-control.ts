import { NO_APPROVAL_MODEL, type Audience, type Autonomy, type PermissionMode } from './control.ts'
import type { PermissionRule, SessionType } from './session.ts'
import { UserError } from './user-error.ts'

const ASK_SQUAD = 'Nobody reads your messages during the work. If a requirement is not clear and the answer changes the work, call `ask_for_help` with the question. Make the small decisions yourself, and report them as assumptions in `complete_ticket`.'
const DECIDE = `Do not wait for an answer. If a requirement is not clear, decide yourself. Select the option that agrees best with the task and the project, and that is easy to change later.
If a different text or a skill tells you to ask a person or to wait for an agreement, make that decision yourself.`
const REPORT_TO_PERSON = 'Report each assumption in your last message.'
const REPORT_TO_BOARD = `Report each assumption in \`complete_ticket\`.
Call \`ask_for_help\` only if you cannot do the work, for example because an access is missing, or if your instructions name the case. An unclear requirement is not a reason.`
const PLAN = `
## Plan

This session starts in the permission mode \`plan\`. Read and search, but do not change files. Your last message is the plan.
A person can select a different mode later. A message then tells you the new mode.
`

/** Why the agent of a ticket cannot work in a mode. */
const NOT_FOR_TICKETS: Partial<Record<PermissionMode, string>> = {
  manual: 'nobody can approve a call',
  plan: 'a plan completes no ticket',
}

/**
 * What the autonomy, the permission mode and the audience of a session mean for the agent. No other text of this tool
 * tells an agent when to ask, because two texts could contradict each other.
 */
export class SessionControl {
  readonly #autonomy: Autonomy
  readonly #mode: PermissionMode
  readonly #audience: Audience
  readonly #hasApprovalModel: boolean
  /** The name of the tool that asks the person. It is different in each coding agent. */
  readonly #questionTool: string

  constructor({ autonomy, permission_mode, approvalModel }: SessionType, audience: Audience, questionTool = 'question') {
    this.#autonomy = audience === 'nobody' ? 'auto' : autonomy
    this.#mode = permission_mode
    this.#audience = audience
    this.#hasApprovalModel = approvalModel !== undefined
    this.#questionTool = questionTool
  }

  /** Stops the start of a session that cannot work. */
  check(): void {
    const reason = this.#audience === 'ticket' ? NOT_FOR_TICKETS[this.#mode] : undefined
    if (reason) throw new UserError(`A worker cannot use the permission mode "${this.#mode}", because ${reason}. Use accept_edits, auto or allow_all.`)
    if (this.#mode === 'auto' && !this.#hasApprovalModel) throw new UserError(NO_APPROVAL_MODEL)
  }

  /** The rules about questions and about a plan, for the instructions of the agent. */
  instructions(): string {
    return `## Questions and decisions\n\n${this.#rules()}\n${this.#mode === 'plan' ? PLAN : ''}`
  }

  /** Removes the tool "question" when nobody can answer it, or when the agent must decide. */
  permissions(): PermissionRule[] {
    return this.#autonomy === 'ask' && this.#audience === 'person' ? [] : [{ action: 'question', resource: '*', effect: 'deny' }]
  }

  #rules(): string {
    if (this.#autonomy === 'ask') return this.#audience === 'ticket' ? ASK_SQUAD : this.#askPerson()
    return `${DECIDE}\n${this.#audience === 'ticket' ? REPORT_TO_BOARD : REPORT_TO_PERSON}`
  }

  #askPerson(): string {
    return `A person is present. If a requirement is not clear and the answer changes the work, ask with the tool \`${this.#questionTool}\`. Find facts yourself.`
  }
}
