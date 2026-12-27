import { boardPathsFromEnv, findIssue, loadBoard } from 'light-plan'

/** Selects the ids of issues on the board that BoardLocation shares. Without a board, it selects nothing. */
export class BoardIssues {
  /** Returns each id one time, as the board writes it. */
  existing(texts: readonly string[]): string[] {
    if (texts.length === 0) return []
    try {
      const paths = boardPathsFromEnv()
      if (!paths) return []
      const board = loadBoard(paths)
      return [...new Set(texts.flatMap((text) => findIssue(board, text)?.id ?? []))]
    } catch (error) {
      // An entry without its issues is better than no entry.
      console.error(`Warning: cannot read the board, so the index of the conversations does not name its issues. ${error instanceof Error ? error.message : error}`)
      return []
    }
  }
}
