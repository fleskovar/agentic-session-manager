import type { TeamMember } from '../domain/team.ts'
import { UserError } from '../domain/user-error.ts'
import type { Escalation, OwnerKind, WorkerBasics } from '../domain/worker.ts'
import type { Terminal } from './terminal.ts'

const NOBODY = 'Nobody. The ticket waits for a person'
const KINDS: OwnerKind[] = ['person', 'agent']

/** Asks a person for the settings of a worker. */
export class WorkerInterview {
  readonly #terminal: Terminal
  readonly #members: TeamMember[]
  readonly #sessionTypes: string[]

  constructor(terminal: Terminal, members: TeamMember[], sessionTypes: string[]) {
    this.#terminal = terminal
    this.#members = members
    this.#sessionTypes = sessionTypes
  }

  async run(): Promise<WorkerBasics> {
    if (this.#members.length === 0) throw new UserError('The board has no person and no agent. Add the agent: lpm new person "<name>"')
    const session_type = await this.#terminal.choose('Session type', this.#sessionTypes)
    const identity = await this.#chooseMember('Agent whose tickets this worker does', this.#members)
    const escalate = await this.#askForHelper(this.#members.filter(({ id }) => id !== identity))
    return { session_type, identity, escalate, max_cost: await this.#askForCostLimit() }
  }

  async #askForHelper(members: TeamMember[]): Promise<Escalation | undefined> {
    const to = await this.#chooseMember('Who helps when the agent cannot complete a ticket', members, NOBODY)
    if (to === NOBODY) return undefined
    const kind = await this.#terminal.choose('The helper is', KINDS) as OwnerKind
    const support_ticket = kind === 'agent' && await this.#terminal.confirm('Create a help ticket, so that this agent continues after the answer?')
    return { to, kind, support_ticket }
  }

  /** Returns the id of the member, or the text of the other choice. */
  async #chooseMember(question: string, members: TeamMember[], ...otherChoices: string[]): Promise<string> {
    const label = ({ id, name }: TeamMember) => `${id}  ${name}`
    const selected = await this.#terminal.choose(question, [...otherChoices, ...members.map(label)])
    return members.find((member) => label(member) === selected)?.id ?? selected
  }

  async #askForCostLimit(): Promise<number | undefined> {
    let limit = Number.NaN
    while (!(limit >= 0)) limit = Number(await this.#terminal.ask('Cost limit in US dollars for one run. 0 sets no limit', '10'))
    return limit || undefined
  }
}
