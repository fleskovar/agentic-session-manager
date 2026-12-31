import { spawnSync } from 'node:child_process'
import { BoardSetup } from '../application/board-setup.ts'
import { createWorktree, findSettings, findWorktree, lookForSettings, mainProjectFolder } from '../application/worktree.ts'
import type { Interviewer, Person } from '../domain/interviewer.ts'
import { UserError } from '../domain/user-error.ts'
import { Repository } from '../infrastructure/repository.ts'
import { loadProjectConfig } from '../infrastructure/settings.ts'
import { BoardLocation } from '../infrastructure/tickets/board-location.ts'
import { FeatureBranches } from '../infrastructure/tickets/feature-branches.ts'
import { Lpm } from '../infrastructure/tickets/lpm-program.ts'

const REVIEW_WORKTREE = 'review'

/** The commands "asm lpm init" and "asm lpm review". */
export class LpmCommands {
  readonly #person: Person
  readonly #interviewer: Interviewer

  constructor(person: Person, interviewer: Interviewer) {
    this.#person = person
    this.#interviewer = interviewer
  }

  async init(): Promise<void> {
    const folder = process.cwd()
    const project = mainProjectFolder(lookForSettings(folder) ?? folder)
    await new BoardSetup(project, this.#interviewer, this.#person).create()
    console.log(`The board is in ${project}/.lpm. Look at .lpm/config.yml and at .asm.\nThen commit .asm and .gitignore, and create the squad: asm squad new <name>`)
  }

  /** Opens the feature of the ticket in the worktree "review", and starts the viewer of cdec there. */
  async review(ticket: string): Promise<void> {
    const project = findSettings(process.cwd())
    const main = mainProjectFolder(project)
    const branch = new FeatureBranches(new Lpm(new BoardLocation(main).folder)).of(ticket)
    if (!branch) throw new UserError(`${ticket} is not in a feature, so it has no branch.`)

    const options = { project: main, name: REVIEW_WORKTREE, settings: loadProjectConfig(project).worktree }
    const folder = findWorktree(options) ?? createWorktree({ ...options, link: true })
    const repository = new Repository(folder)
    const changes = repository.changes()
    if (changes) throw new UserError(`The worktree ${folder} has changes:\n${changes}\nCommit or remove them, then run the command again.`)
    try {
      // The commit and not the branch, so that the agents can continue.
      repository.goTo({ commit: branch.name })
    } catch (error) {
      throw new UserError(`The worktree cannot show the branch ${branch.name}. It does not exist before an agent does a ticket of the feature.\n${error instanceof Error ? error.message : error}`, { cause: error })
    }
    console.log(`${ticket}: ${folder} has the last commit of ${branch.name}.\nWrite your decision in the ticket. An approval on the page of cdec does not close it.`)
    const { error } = spawnSync('cdec', ['ui'], { cwd: folder, stdio: 'inherit' })
    if (error) throw new UserError('This needs the program "cdec". To install it: pip install code-constraints', { cause: error })
  }
}
