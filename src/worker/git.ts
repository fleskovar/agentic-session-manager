import { spawnSync } from 'node:child_process'
import { UserError } from '../config.ts'

/** The lpm provider changes the board while the agent works, so the board is not a part of the ticket. */
const WORK = ['--', ':/', ':(exclude,glob)**/.lpm', ':(exclude,glob)**/.lpm/**']

/** The state of the project before a ticket. */
export interface StartState {
  commit: string
  branch?: string
}

export class Repository {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = folder
  }

  requireClean(): void {
    if (this.#try('rev-parse', '--show-toplevel').status !== 0) throw new UserError(`${this.#folder} is not a git repository. A worker needs one.`)
    if (this.#try('rev-parse', '--verify', 'HEAD').status !== 0) throw new UserError('The repository has no commit. A worker needs one.')
    const changes = this.changes()
    if (changes) throw new UserError(`The project folder has uncommitted changes:\n${changes}\nCommit them, or use --worktree to work in a new worktree.`)
  }

  changes(): string {
    return this.#git('status', '--porcelain', ...WORK)
  }

  state(): StartState {
    return { commit: this.#git('rev-parse', 'HEAD'), branch: this.#try('symbolic-ref', '--short', 'HEAD').stdout.trim() || undefined }
  }

  /** Makes one commit from all changes since the start, and returns its hash. Returns nothing when there is no change. */
  commit(start: StartState, message: string): string | undefined {
    const { commit, branch } = this.state()
    if (branch !== start.branch) throw new Error(`The agent changed the branch from ${start.branch ?? 'a detached HEAD'} to ${branch ?? 'a detached HEAD'}.`)
    // The agent made its own commits. This keeps their content.
    if (commit !== start.commit) this.#git('reset', '--soft', start.commit)
    return this.#commitWork(message)
  }

  /** Commits all changes to a new branch, then goes back to the start. Returns the branch, or nothing without changes. */
  saveAndRestore(start: StartState, ticket: string, message: string): string | undefined {
    const now = this.state()
    if (!this.changes() && now.commit === start.commit && now.branch === start.branch) return undefined
    const branch = this.#freeBranch(ticket)
    this.#git('switch', '--create', branch)
    this.#commitWork(message, '--no-verify')
    // The commits of the agent are in the new branch, so the start branch can go back.
    if (start.branch) {
      this.#git('branch', '--force', start.branch, start.commit)
      this.#git('switch', start.branch)
    } else {
      this.#git('switch', '--detach', start.commit)
    }
    return branch
  }

  #commitWork(message: string, ...options: string[]): string | undefined {
    this.#git('add', '--all', ...WORK)
    if (this.#try('diff', '--cached', '--quiet', ...WORK).status === 0) return undefined
    this.#git('commit', '--quiet', '--message', message, ...options, ...WORK)
    return this.#git('rev-parse', 'HEAD')
  }

  #freeBranch(ticket: string): string {
    const name = ticket.replace(/[^\w-]+/g, '-')
    for (let attempt = 1; ; attempt += 1) {
      const branch = `agent/${name}-attempt-${attempt}`
      if (this.#try('rev-parse', '--verify', `refs/heads/${branch}`).status !== 0) return branch
    }
  }

  #git(...args: string[]): string {
    const { status, stdout, stderr } = this.#try(...args)
    if (status !== 0) throw new Error(`"git ${args[0]}" failed:\n${(stderr + stdout).trim()}`)
    return stdout.trim()
  }

  #try(...args: string[]) {
    const { error, ...result } = spawnSync('git', args, { cwd: this.#folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (error) throw error
    return result
  }
}
