import {
  addComment, BoardError, childrenOf, claimIssue, ConflictError, createIssue, DocumentCache, findBoardPaths, findIssue, findResource, flagIssue,
  instructionsFor, isGatedType, linkIssue, loadBoard, moveNode, nextTasks, parseActivity, pullBoard, reviewWaitStatusId, reviewWorkStatusId,
  splitActivity, terminalStatusId, updateNode,
  type Issue, type LoadedBoard,
} from 'light-plan'
import { text } from 'node:stream/consumers'
import { z } from 'zod'
import type { Completion, Failure, Ticket, TicketProvider } from '../../domain/ticket.ts'
import { UserError } from '../../domain/user-error.ts'
import type { ProviderInput } from './provider.ts'

/** Another worker can take the same ticket first. */
const CLAIM_ATTEMPTS = 5

const lpmOptions = z.strictObject({
  /** The status that puts a ticket back in the queue. The default is "ready", or the first status of the board. */
  ready_status: z.string().optional(),
  /** Also take the tickets that have no assignee. */
  include_unassigned: z.boolean().default(false),
})

interface LpmOptions {
  ready_status?: string
  include_unassigned: boolean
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
  const board = new Board(project, input)
  try {
    console.log(JSON.stringify(await run(board, operation, data)))
  } catch (error) {
    if (error instanceof BoardError) throw new UserError([error.message, ...error.details].join('\n'), { cause: error })
    throw error
  }
}

async function run(board: TicketProvider, operation: string, data: object): Promise<object> {
  // The worker and this provider are two parts of one program, so the types agree.
  if (operation === 'next') return { ticket: await board.next() }
  if (operation === 'complete') await board.complete(data as Completion)
  else if (operation === 'fail') await board.fail(data as Failure)
  else throw new UserError(`Unknown provider operation: ${operation}. Use next, complete or fail.`)
  return {}
}

interface TicketMove {
  status?: string
  assignee?: string
}

class Board implements TicketProvider {
  readonly #paths
  readonly #cache = new DocumentCache()
  readonly #input: LpmInput

  constructor(project: string, input: LpmInput) {
    const paths = findBoardPaths(project)
    if (!paths) throw new UserError(`There is no light-plan board in ${project}. Create one with "lpm init".`)
    this.#paths = paths
    this.#input = input
  }

  async next(): Promise<Ticket | null> {
    try {
      pullBoard(this.#paths, { maxAgeMs: 10_000 })
    } catch (error) {
      console.error(`Cannot update the board from its remote: ${error instanceof Error ? error.message : error}`)
    }
    const { identity, options: { include_unassigned } } = this.#input
    for (let attempt = 1; attempt <= CLAIM_ATTEMPTS; attempt += 1) {
      const board = this.#load()
      const agent = findResource(board, identity)
      if (!agent) throw new UserError(`The board has no person or agent "${identity}".`)
      // A review approves the work of other agents, so it goes only to the agent or the role that somebody selected.
      const reviewers = [identity, ...agent.covers]
      const candidate = nextTasks(board, identity, { includeUnassigned: include_unassigned }).find(({ stage, issue }) => stage === 'work' || reviewers.includes(issue.assignee ?? ''))
      if (!candidate) return null
      try {
        // A second worker with the same identity claimed it a moment ago.
        if (claimIssue(board, candidate.issue, { assignee: identity }).alreadyHeld) continue
      } catch (error) {
        if (error instanceof ConflictError) continue
        throw error
      }
      return this.#ticket(candidate.issue.id)
    }
    return null
  }

  async complete(completion: Completion): Promise<void> {
    const { ticket, report, conversations, commit } = completion
    this.#comment(ticket, [report || 'The work is complete.', commit && `Commit: ${commit}`, conversationLine(conversations)])
    const board = this.#load()
    // The reviewer added a correction, so the board offers the review again when the correction is done.
    if (isReopened(board, this.#issue(board, ticket))) return
    const done = terminalStatusId(board.config)
    if (!done) throw new UserError('The board has no status with "terminal: true".')
    moveNode(board, this.#issue(board, ticket), { status: done })
  }

  async fail(failure: Failure): Promise<void> {
    const { ticket, message, report, conversations, branch, action, escalate } = failure
    const comment = [message, report && `Last message of the agent:\n\n${report}`, branch && `The changes are in the local branch \`${branch}\`.`, conversationLine(conversations)]
    const status = this.#returnStatus(ticket)
    if (action === 'retry') {
      this.#comment(ticket, comment)
      this.#move(ticket, { status })
      return
    }
    if (escalate?.support_ticket) {
      const support = this.#createSupportTicket(ticket, escalate.to, joinParts(comment))
      this.#comment(ticket, [`This ticket waits for the support ticket ${support}.`, ...comment])
      const board = this.#load()
      linkIssue(board, this.#issue(board, ticket), { dependsOn: [support] })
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
    const board = this.#load()
    flagIssue(board, this.#issue(board, ticket), { reason: 'help', comment: joinParts(comment), author: this.#author(board) })
  }

  #createSupportTicket(ticket: string, assignee: string, comment: string): string {
    const board = this.#load()
    const { type, title, parentId } = this.#issue(board, ticket)
    const support = createIssue(board, { type, title: `Help with ${ticket}: ${title}`, parentId: parentId ?? undefined, assignee, status: this.#readyStatus() })
    const body = `${ticket} waits for this ticket. Remove the cause that stops the work, then write the solution in a comment on ${ticket}.\n\n## What stopped the work\n\n${comment}\n`
    const changed = this.#load()
    updateNode(changed, this.#issue(changed, support.id), { body })
    return support.id
  }

  #ticket(id: string): Ticket {
    const board = this.#load()
    const issue = this.#issue(board, id)
    const { title, type, attributes } = issue
    return { id, title, prompt: instructionsFor(board, id, { includeComments: true }).text, metadata: { ...attributes, type }, turns: this.#turns(issue) }
  }

  /** lpm writes an activity entry for each claim, and one when a person clears the flag. */
  #turns(issue: Issue): number {
    const entries = parseActivity(splitActivity(issue.body).activity)
    const lastAnswer = entries.findLastIndex(({ heading }) => heading === 'flag cleared')
    return entries.slice(lastAnswer + 1).filter(({ heading }) => heading === 'claimed').length
  }

  #comment(ticket: string, parts: (string | undefined)[]): void {
    const board = this.#load()
    addComment(board, ticket, { body: joinParts(parts), author: this.#author(board) })
  }

  #move(ticket: string, change: TicketMove): void {
    const board = this.#load()
    moveNode(board, this.#issue(board, ticket), change)
  }

  /** The status that puts the ticket back in its queue. A reopened ticket has the correct status already. */
  #returnStatus(ticket: string): string | undefined {
    const board = this.#load()
    const issue = this.#issue(board, ticket)
    if (isReopened(board, issue)) return undefined
    const isReview = issue.status === reviewWorkStatusId(board.config)
    return (isReview && reviewWaitStatusId(board.config)) || this.#readyStatus()
  }

  #readyStatus(): string {
    const { statuses, default_status } = this.#load().config
    return this.#input.options.ready_status ?? statuses.find(({ id }) => id === 'ready')?.id ?? default_status
  }

  #author(board: LoadedBoard): string {
    return findResource(board, this.#input.identity)?.title ?? this.#input.identity
  }

  #issue(board: LoadedBoard, id: string): Issue {
    const issue = findIssue(board, id)
    if (!issue) throw new UserError(`${id} is not on the board.`)
    return issue
  }

  /** Each change makes the loaded board old, so each operation reads it again. */
  #load(): LoadedBoard {
    return loadBoard(this.#paths, { cache: this.#cache })
  }
}

/** True for a feature or an epic that is not in review now, because it got new work. */
function isReopened(board: LoadedBoard, issue: Issue): boolean {
  const hasChildren = childrenOf(board.issues, issue).length > 0
  return isGatedType(board.config, issue.type) && hasChildren && issue.status !== reviewWorkStatusId(board.config)
}

/** A reader finds the conversation with this id in the index, or with "opencode session export". */
function conversationLine(conversations: readonly string[] = []): string | undefined {
  return conversations.length > 0 ? `Conversation: ${conversations.join(', ')}` : undefined
}

function joinParts(parts: (string | undefined)[]): string {
  return parts.filter(Boolean).join('\n\n')
}
