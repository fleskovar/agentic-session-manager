import { text } from 'node:stream/consumers'
import { z } from 'zod'
import type { Completion, Failure, Ticket, TicketProvider } from '../../domain/ticket.ts'
import { UserError } from '../../domain/user-error.ts'
import { FeatureBranches } from './feature-branches.ts'
import { Lpm } from './lpm-program.ts'
import type { ProviderInput } from './provider.ts'

/** Another worker can take the same ticket first. */
const CLAIM_ATTEMPTS = 5
/** The most tickets that one call of "next_tasks" can return. */
const QUEUE_LIMIT = 50

const lpmOptions = z.strictObject({
  /** The status of a ticket that can start. A ticket that returns to the queue gets it. The default is "ready", or the first status of the board. */
  ready_status: z.string().optional(),
  /** Also take the tickets that have no assignee. */
  include_unassigned: z.boolean().default(false),
  /** Give each ticket the branch of its feature. */
  feature_branches: z.boolean().default(false),
})

interface LpmOptions {
  ready_status?: string
  include_unassigned: boolean
  feature_branches: boolean
}

interface LpmInput {
  identity: string
  options: LpmOptions
}

/** Runs one operation: the input is a JSON object on stdin, and the output is a JSON object on stdout. */
export async function runLpmProvider(operation: string, project: string): Promise<void> {
  const { options: rawOptions, ...data } = JSON.parse(await text(process.stdin)) as ProviderInput
  const checked = lpmOptions.safeParse(rawOptions)
  if (!checked.success) throw new UserError(`The options of the lpm provider are not valid:\n${z.prettifyError(checked.error)}`)
  const input = { identity: data.identity, options: checked.data }
  console.log(JSON.stringify(await run(new Board(project, input), operation, data)))
}

async function run(board: TicketProvider, operation: string, data: object): Promise<object> {
  // The worker and this provider are two parts of one program, so the types agree.
  if (operation === 'next') return { ticket: await board.next() }
  if (operation === 'complete') await board.complete(data as Completion)
  else if (operation === 'fail') await board.fail(data as Failure)
  else throw new UserError(`Unknown provider operation: ${operation}. Use next, complete or fail.`)
  return {}
}

/** An issue of the board, as `lpm` writes it in JSON. */
interface LpmIssue {
  id: string
  type: string
  title: string
  status: string
  parentId: string | null
  attributes: Record<string, unknown>
  /** The text, and the log of the changes below it. */
  body: string
}

/** The person or the agent that this provider works for. */
interface LpmPerson {
  id: string
  title: string
  /** The ids of its roles. */
  covers: string[]
}

const issueDocument = z.object({
  id: z.string(), type: z.string(), title: z.string(), status: z.string(), parentId: z.string().nullable(), attributes: z.record(z.string(), z.unknown()), body: z.string(),
})
const personDocument = z.object({ kind: z.literal('resource'), id: z.string(), title: z.string(), covers: z.array(z.string()) })
const taskList = z.object({ tasks: z.array(z.object({ id: z.string(), status: z.string(), assignee: z.string().nullable(), stage: z.enum(['work', 'review']) })) })
const boardOverview = z.object({
  statuses: z.array(z.object({ id: z.string(), terminal: z.boolean().default(false), active: z.boolean().default(false), review: z.boolean().default(false) })),
  defaultStatus: z.string(),
})
const brief = z.object({ instructions: z.string() })
const createdDocument = z.object({ created: z.string() })

interface TicketMove {
  status?: string
  assignee?: string
}

class Board implements TicketProvider {
  readonly #lpm: Lpm
  readonly #input: LpmInput
  readonly #branches: FeatureBranches

  constructor(boardFolder: string, input: LpmInput) {
    this.#lpm = new Lpm(boardFolder, input.identity)
    this.#input = input
    this.#branches = new FeatureBranches(this.#lpm)
  }

  async next(): Promise<Ticket | null> {
    const agent = this.#agent()
    // A review approves the work of other agents, so it goes only to the agent or the role that somebody selected.
    const reviewers = [agent.id, ...agent.covers]
    const unreleased = this.#unreleasedStatus()
    for (let attempt = 1; attempt <= CLAIM_ATTEMPTS; attempt += 1) {
      const { tasks } = taskList.parse(this.#lpm.call('next_tasks', { assignee: agent.id, includeUnassigned: this.#input.options.include_unassigned, limit: QUEUE_LIMIT }))
      const candidate = tasks.find(({ stage, status, assignee }) => (stage === 'work' ? status !== unreleased : reviewers.includes(assignee ?? '')))
      if (!candidate) {
        // ponytail: lpm has no filter for the status, so a ready ticket behind these does not start. Add the filter when lpm has one.
        if (tasks.length === QUEUE_LIMIT) console.error(`The first ${QUEUE_LIMIT} tickets in the queue of ${agent.title} cannot start, and lpm shows no more. Give a ready ticket a higher priority.`)
        return null
      }
      if (this.#claim(candidate.id, candidate.status)) return this.#ticket(candidate.id)
    }
    return null
  }

  async complete(completion: Completion): Promise<void> {
    const { ticket, report, conversations, commit } = completion
    this.#comment(ticket, [report || 'The work is complete.', commit && `Commit: ${commit}`, conversationLine(conversations)])
    // The reviewer added a correction, so the board offers the review again when the correction is done.
    if (isReopened(this.#issue(ticket))) return
    const done = this.#overview().statuses.find(({ terminal }) => terminal)
    if (!done) throw new UserError('The board has no status with "terminal: true".')
    this.#move(ticket, { status: done.id })
  }

  async fail(failure: Failure): Promise<void> {
    const { ticket, message, report, conversations, branch, action, escalate } = failure
    const comment = [message, report && `Last message of the agent:\n\n${report}`, branch && `The changes are in the local branch \`${branch}\`.`, conversationLine(conversations)]
    // The session stopped just after a guardrail closed the ticket. With a branch, the changes are not in the closed ticket, so it opens again.
    if (!branch && this.#isClosed(ticket)) return this.#comment(ticket, comment)
    const status = this.#returnStatus(ticket)
    if (action === 'retry') {
      this.#comment(ticket, comment)
      this.#move(ticket, { status })
      return
    }
    if (escalate?.support_ticket) {
      const support = this.#createSupportTicket(ticket, escalate.to, joinParts(comment))
      this.#comment(ticket, [`This ticket waits for the support ticket ${support}.`, ...comment])
      this.#lpm.run(['link', ticket, '--depends-on', support])
      this.#move(ticket, { status })
      return
    }
    if (escalate?.kind === 'agent') {
      this.#comment(ticket, comment)
      // lpm offers no flagged ticket, so a flag would stop the next agent.
      this.#move(ticket, { status, assignee: escalate.to })
      return
    }
    if (escalate) this.#move(ticket, { assignee: escalate.to })
    this.#lpm.run(['flag', ticket, '--reason', 'help', '--file', '-', `--author=${this.#agent().title}`], joinParts(comment))
  }

  /** Returns false when a different worker took the ticket first. */
  #claim(ticket: string, status: string): boolean {
    this.#approveConditions(ticket)
    try {
      // A second worker with the same identity claimed it a moment ago. The JSON of lpm does not wait for long conditions.
      return !/^ *already yours and in progress$/m.test(this.#lpm.run(['task', 'start', ticket]))
    } catch (error) {
      // The ticket is ours, but lpm cannot measure a number of its conditions. The guardrails report this to the agent.
      if (error instanceof UserError && /^Started /m.test(error.message)) return true
      if (this.#issue(ticket).status === status) throw error
      return false
    }
  }

  /** `lpm` starts no ticket with a command that nobody approved. The guardrails approve the same commands later. */
  #approveConditions(ticket: string): void {
    try {
      this.#lpm.run(['conditions', 'approve', ticket])
    } catch (error) {
      // An earlier version of lpm has no conditions.
      if (!(error instanceof UserError && error.message.includes('unknown command'))) throw error
    }
  }

  #createSupportTicket(ticket: string, assignee: string, comment: string): string {
    const { type, title, parentId } = this.#issue(ticket)
    const body = `${ticket} waits for this ticket. Remove the cause that stops the work, then write the solution in a comment on ${ticket}.\n\n## What stopped the work\n\n${comment}\n`
    const support = { type, title: `Help with ${ticket}: ${title}`, parent: parentId ?? undefined, assignee, status: this.#readyStatus(), body }
    return createdDocument.parse(this.#lpm.call('create_document', support)).created
  }

  #ticket(id: string): Ticket {
    const { instructions } = brief.parse(this.#lpm.call('get_instructions', { id, includeComments: true }))
    const issue = this.#issue(id)
    const { title, type, attributes } = issue
    const branch = this.#input.options.feature_branches ? this.#branches.of(id) : undefined
    return { id, title, prompt: instructions, metadata: { ...attributes, type }, turns: countTurns(issue), branch }
  }

  #comment(ticket: string, parts: (string | undefined)[]): void {
    this.#lpm.run(['comment', ticket, '--file', '-', `--author=${this.#agent().title}`], joinParts(parts))
  }

  #move(ticket: string, { status, assignee }: TicketMove): void {
    if (status === undefined && assignee === undefined) return
    this.#lpm.run(['move', ticket, ...(status === undefined ? [] : ['--status', status]), ...(assignee === undefined ? [] : ['--assignee', assignee])])
  }

  #isClosed(ticket: string): boolean {
    const { status } = this.#issue(ticket)
    return this.#overview().statuses.some(({ id, terminal }) => id === status && terminal)
  }

  /** The status that puts the ticket back in its queue. A reopened ticket has the correct status already. */
  #returnStatus(ticket: string): string | undefined {
    const issue = this.#issue(ticket)
    if (isReopened(issue)) return undefined
    const { statuses } = this.#overview()
    const isReview = statuses.some(({ id, review, active }) => id === issue.status && review && active)
    const waitForReview = statuses.find(({ review, active }) => review && !active)
    return (isReview && waitForReview?.id) || this.#readyStatus()
  }

  /** The status of a new ticket. A ticket waits there until somebody makes it ready. Without a separate ready status, no ticket waits. */
  #unreleasedStatus(): string | undefined {
    const overview = this.#overview()
    return overview.defaultStatus === this.#readyStatus(overview) ? undefined : overview.defaultStatus
  }

  #readyStatus({ statuses, defaultStatus } = this.#overview()): string {
    return this.#input.options.ready_status ?? statuses.find(({ id }) => id === 'ready')?.id ?? defaultStatus
  }

  #agent(): LpmPerson {
    const { identity } = this.#input
    const [agent] = this.#lpm.documents([identity])
    const checked = personDocument.safeParse(agent)
    if (!checked.success) throw new UserError(`The board has no person or agent "${identity}".`)
    return checked.data
  }

  #issue(id: string): LpmIssue {
    return issueDocument.parse(this.#lpm.call('get_document', { id, includeComments: false }))
  }

  #overview(): z.infer<typeof boardOverview> {
    return boardOverview.parse(this.#lpm.call('board_overview'))
  }
}

/** The titles of the log that `lpm` keeps below the text of an issue, for example "claimed". The oldest is the first. */
function logTitles({ body }: LpmIssue): string[] {
  const [, log = ''] = body.split('<!-- lpm:activity -->')
  return [...log.matchAll(/^### \d{4}-\S+Z — .+? — (.+)$/gm)].map(([, title = '']) => title.trim())
}

/** How often an agent took the ticket since a person cleared the flag. */
function countTurns(issue: LpmIssue): number {
  const titles = logTitles(issue)
  return titles.slice(titles.lastIndexOf('flag cleared') + 1).filter((title) => title === 'claimed').length
}

/** True for a feature or an epic that is not in review now, because its reviewer added new work. */
function isReopened(issue: LpmIssue): boolean {
  const titles = logTitles(issue)
  return titles.slice(titles.lastIndexOf('claimed') + 1).some((title) => title.startsWith('status rolled up'))
}

/** A reader finds the conversation with this id in the index, or with "opencode session export". */
function conversationLine(conversations: readonly string[] = []): string | undefined {
  return conversations.length > 0 ? `Conversation: ${conversations.join(', ')}` : undefined
}

function joinParts(parts: (string | undefined)[]): string {
  return parts.filter(Boolean).join('\n\n')
}
