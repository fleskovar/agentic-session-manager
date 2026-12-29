import { z } from 'zod'
import { Lpm } from './lpm-program.ts'

const boardDocuments = z.array(z.object({ id: z.string(), kind: z.string() }))

/** Selects the ids of issues on the board that BoardLocation shares. Without a board, it selects nothing. */
export class BoardIssues {
  /** Returns each id one time, as the board writes it. */
  existing(texts: readonly string[]): string[] {
    if (texts.length === 0 || !process.env.LPM_BOARD_PATH) return []
    try {
      const documents = boardDocuments.parse(new Lpm().documents([...new Set(texts)]))
      return [...new Set(documents.filter(({ kind }) => kind === 'issue').map(({ id }) => id))]
    } catch (error) {
      // An entry without its issues is better than no entry.
      console.error(`Warning: cannot read the board, so the index of the conversations does not name its issues. ${error instanceof Error ? error.message : error}`)
      return []
    }
  }
}
