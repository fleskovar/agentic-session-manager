import { z } from 'zod'
import type { TicketBranch } from '../../domain/ticket.ts'
import type { Lpm } from './lpm-program.ts'

/** The type of issue that owns a branch. The board template for squads and the templates of `lpm` have it. */
const FEATURE = 'feature'
// ponytail: the guardrails that merge a feature also contain this name. Make it a setting when a project needs a different one.
const MAIN = 'main'

const issueDocument = z.object({ id: z.string(), type: z.string(), parentId: z.string().nullable() })

/** Knows which branch belongs to an issue of a light-plan board: the one of its feature. */
export class FeatureBranches {
  readonly #lpm: Lpm

  constructor(lpm: Lpm) {
    this.#lpm = lpm
  }

  /** The issue can be the feature or an issue in it. An issue outside a feature has no branch. */
  of(issue: string): TicketBranch | undefined {
    const { id, type, parentId } = issueDocument.parse(this.#lpm.call('get_document', { id: issue, includeComments: false }))
    if (type === FEATURE) return { name: `feature/${id}`, base: MAIN }
    return parentId === null ? undefined : this.of(parentId)
  }
}
