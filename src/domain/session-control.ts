import type { Audience, Autonomy } from './control.ts'
import type { PermissionRule, SessionType } from './session.ts'

const ASK_PERSON = 'A person is present. If a requirement is not clear and the answer changes the work, ask with the tool `question`. Find facts yourself.'
const ASK_SQUAD = 'Nobody reads your messages during the work. If a requirement is not clear and the answer changes the work, call `ask_for_help` with the question. Make the small decisions yourself, and report them as assumptions in `complete_ticket`.'
const DECIDE = `Do not wait for an answer. If a requirement is not clear, decide yourself. Select the option that agrees best with the task and the project, and that is easy to change later.
If a different text or a skill tells you to ask a person or to wait for an agreement, make that decision yourself.`
const REPORT_TO_PERSON = 'Report each assumption in your last message.'
const REPORT_TO_BOARD = `Report each assumption in \`complete_ticket\`.
Call \`ask_for_help\` only if you cannot do the work, for example because an access is missing, or if your instructions name the case. An unclear requirement is not a reason.`

/**
 * What the autonomy and the audience of a session mean for the agent. No other text of this tool tells an agent when to
 * ask, because two texts could contradict each other.
 */
export class SessionControl {
  readonly #autonomy: Autonomy
  readonly #audience: Audience

  constructor({ autonomy }: SessionType, audience: Audience) {
    this.#autonomy = audience === 'nobody' ? 'auto' : autonomy
    this.#audience = audience
  }

  /** The rules about questions, for the instructions of the agent. */
  instructions(): string {
    return `## Questions and decisions\n\n${this.#rules()}\n`
  }

  /** Removes the tool "question" when nobody can answer it, or when the agent must decide. */
  permissions(): PermissionRule[] {
    return this.#autonomy === 'ask' && this.#audience === 'person' ? [] : [{ action: 'question', resource: '*', effect: 'deny' }]
  }

  #rules(): string {
    if (this.#autonomy === 'ask') return this.#audience === 'ticket' ? ASK_SQUAD : ASK_PERSON
    return `${DECIDE}\n${this.#audience === 'ticket' ? REPORT_TO_BOARD : REPORT_TO_PERSON}`
  }
}
