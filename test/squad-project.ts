import { cpSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { SquadRunner } from '../src/application/squad-runner.ts'
import { SquadFile } from '../src/infrastructure/tickets/squad-file.ts'
import type { FakeModel } from './fake-model.ts'
import { initBoard, NO_LPM, readIssue, runLpm } from './lpm-board.ts'
import { createSessionProject } from './session-project.ts'
import { createFolder } from './support.ts'

export const SQUAD = '.asm/squads/shop.squad.yml'

/** For each title. */
export type SquadTickets = Record<string, [assignee: string, command: string]>
type SquadSetup = { squad: string; tickets: SquadTickets; settings?: string; modelName?: string }

/** A board with the person "Ana" (RS-1) and an empty feature T-3. */
function createBoardTemplate(): string {
  const project = createFolder({})
  const lpm = (...args: string[]) => runLpm(project, ...args)
  initBoard(project)
  lpm('new', 'person', 'Ana')
  lpm('new', 'program', 'Program')
  lpm('new', 'epic', 'Epic', '--parent', 'T-1')
  lpm('new', 'feature', 'Feature', '--parent', 'T-2')
  return join(project, '.lpm')
}

const TEMPLATE = NO_LPM ? '' : createBoardTemplate()

export function addBoard(project: string): string {
  cpSync(TEMPLATE, join(project, '.lpm'), { recursive: true })
  return project
}

/** A git project with a board, and with tickets that contain a command for the scripted model. */
export function createSquadProject(model: FakeModel, { squad, tickets, settings = '', modelName }: SquadSetup) {
  const base = createSessionProject(model, { settings, modelName, files: { '.gitignore': '.lpm\n', [SQUAD]: squad } })
  const { project, git } = base
  addBoard(project)
  new SquadRunner(new SquadFile(project, 'shop', project)).join()
  for (const [title, [assignee, command]] of Object.entries(tickets)) {
    const file = join(createFolder({ 'body.md': `RUN ${command}\n` }), 'body.md')
    const id = /T-\d+/.exec(runLpm(project, 'new', 'user_story', title, '--parent', 'T-3', '--status', 'ready', '--assignee', assignee))?.[0]
    runLpm(project, 'set', id!, '--body-file', file)
  }
  git('add', '--all')
  git('commit', '--quiet', '--message', 'start')
  const issue = (id: string) => readIssue(project, id)
  const worktree = (name: string) => join(dirname(project), `${basename(project)}-worktrees`, name)
  return { ...base, issue, worktree }
}
