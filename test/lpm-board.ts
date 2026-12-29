import { execFileSync, spawnSync } from 'node:child_process'
import { Lpm } from '../src/infrastructure/tickets/lpm-program.ts'
import { createFolder } from './support.ts'

/** The reason to skip a test that needs the program lpm, or false. */
export const NO_LPM = spawnSync('lpm', ['--version']).status !== 0 && 'lpm is not in the PATH'

// No test uses the settings of the person who runs it. The programs that a test starts get these values too.
process.env.LPM_HOME = createFolder({})
delete process.env.LPM_USER
delete process.env.LPM_BOARD_PATH

export type BoardIssue = { status: string; assignee: string | null; flag: string | null; depends_on: string[]; title: string }
type IssueDocument = BoardIssue & { blockedBy: string[] }
type TeamDocument = { id: string; title: string; type: string; covers: string[]; attributes: { discipline: string | null } }
type IssueComment = { author: string; body: string }

/** Runs one command of lpm in the folder, and returns its output. */
export function runLpm(folder: string, ...args: string[]): string {
  return execFileSync('lpm', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** Adds an empty board to the folder. Its issues have the ids T-1, T-2 and so on. */
export function initBoard(folder: string): void {
  runLpm(folder, 'init', '--template', 'scrum', '--prefix', 'T', '--local', '--no-omni', '--no-git')
}

export function readIssue(folder: string, id: string): BoardIssue {
  const { status, assignee, flag, blockedBy, title } = new Lpm(folder).call('get_document', { id }) as IssueDocument
  return { status, assignee, flag, depends_on: blockedBy, title }
}

export function readComments(folder: string, id: string): string[] {
  const { comments } = new Lpm(folder).call('get_document', { id }) as { comments: IssueComment[] }
  return comments.map(({ author, body }) => `${author}: ${body}`)
}

/** Each person and each role of the board, in the order of their ids. */
export function readTeam(folder: string): TeamDocument[] {
  const lpm = new Lpm(folder)
  const { documents } = lpm.call('list_documents', { kind: 'resource' }) as { documents: TeamDocument[] }
  return lpm.documents(documents.map(({ id }) => id).sort()) as TeamDocument[]
}
