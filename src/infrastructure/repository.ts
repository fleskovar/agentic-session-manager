import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { StartState, TicketBranch } from '../domain/ticket.ts'
import { UserError } from '../domain/user-error.ts'
import type { ChangedFile } from '../domain/worker-run.ts'

/** The lpm provider changes the board while the agent works, so the board is not a part of the ticket. */
const WORK = ['--', ':/', ':(exclude,glob)**/.lpm', ':(exclude,glob)**/.lpm/**']

/** This line comes before each path that the tool hides from git. */
const HIDDEN = '# Added by asm'

const ENTER_ATTEMPTS = 3

export class Repository {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = folder
  }

  /** The top folder of the checkout, or nothing outside a git repository. */
  root(): string | undefined {
    const { status, stdout } = this.#try('rev-parse', '--show-toplevel')
    return status === 0 ? stdout.trim() : undefined
  }

  /** True in a worktree of "git worktree add". The main checkout and a submodule are not linked worktrees. */
  isLinkedWorktree(): boolean {
    const folder = (name: string) => this.#git('rev-parse', '--path-format=absolute', name)
    return folder('--git-dir') !== folder('--git-common-dir')
  }

  /** The top folder of the main checkout, or nothing outside a git repository. */
  mainCheckout(): string | undefined {
    const root = this.root()
    if (root === undefined || !this.isLinkedWorktree()) return root
    // For a submodule, git lists the folder with its data in ".git/modules". That folder knows its checkout.
    const [listed = root] = this.checkouts()
    return new Repository(listed).root() ?? listed
  }

  /** The folders that "git worktree list" prints, with the main one first. */
  checkouts(): string[] {
    const { stdout } = this.#try('worktree', 'list', '--porcelain')
    return [...stdout.matchAll(/^worktree (.+)$/gm)].map(([, path = '']) => path)
  }

  requireClean(): void {
    if (this.root() === undefined) throw new UserError(`${this.#folder} is not a git repository. A worker needs one.`)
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

  /** Selects the branch, and creates it if necessary. Returns false when a different worktree uses it. */
  enter(branch: TicketBranch): boolean {
    let problem = ''
    // The other worktree can release the branch after git refused it here. Only a problem that stays is an error.
    for (let attempt = 1; attempt <= ENTER_ATTEMPTS; attempt += 1) {
      const { status, stderr } = this.#select(branch)
      if (status === 0) return true
      if (this.#git('worktree', 'list', '--porcelain').split('\n').includes(`branch refs/heads/${branch.name}`)) return false
      problem = stderr.trim()
    }
    throw new Error(`Git cannot select the branch "${branch.name}", which starts from "${branch.base}":\n${problem}`)
  }

  /** Selects the branch of the state. Without a branch, it selects the commit and blocks no branch. */
  goTo({ branch, commit }: StartState): void {
    this.#git('switch', '--quiet', ...(branch ? [branch] : ['--detach', commit]))
  }

  /** Makes one commit from all changes since the start, and returns its hash. Returns nothing when there is no change. */
  commit(start: StartState, message: string): string | undefined {
    const { commit, branch } = this.state()
    if (branch !== start.branch) throw new Error(`The agent changed the branch from ${start.branch ?? 'a detached HEAD'} to ${branch ?? 'a detached HEAD'}.`)
    const conflicts = this.#conflicts()
    if (conflicts.length > 0) throw new Error(`These files have conflicts from a merge: ${conflicts.join(', ')}.`)
    // Without a merge commit, git would report the same conflicts again in a later merge.
    const hasMerge = this.#git('rev-list', '--merges', `${start.commit}..${commit}`) !== ''
    // The agent made its own commits. This keeps their content.
    if (commit !== start.commit && !hasMerge) this.#git('reset', '--soft', start.commit)
    return this.#commitWork(message) ?? (hasMerge ? commit : undefined)
  }

  /** Commits all changes to a new branch, then goes back to the start. Returns the branch, or nothing without changes. */
  saveAndRestore(start: StartState, ticket: string, message: string): string | undefined {
    const now = this.state()
    if (!this.changes() && !this.#isMerging() && now.commit === start.commit && now.branch === start.branch) return undefined
    const branch = this.#freeBranch(ticket)
    // Git does not change the branch while a file has a conflict, and "git switch" refuses it during a merge.
    this.#git('add', '--all', ...WORK)
    this.#git('checkout', '--quiet', '-b', branch)
    this.#commitWork(message, '--no-verify')
    // The commits of the agent are in the new branch, so the start branch can go back.
    if (start.branch) this.#git('branch', '--force', start.branch, start.commit)
    this.goTo(start)
    return branch
  }

  /** Puts the saved changes of a branch in the folder, without a commit. Returns the files with conflicts. */
  restore(branch: string): string[] {
    const { status, stdout, stderr } = this.#try('merge', '--squash', '--quiet', branch)
    const conflicts = this.#conflicts()
    if (status !== 0 && conflicts.length === 0) throw new Error(`Git cannot restore the changes of the branch "${branch}":\n${(stderr + stdout).trim()}`)
    return conflicts
  }

  /** All changes since the start, also the ones in the commits of the agent. It waits for no lock of git, because the agent can use git now. */
  changedFiles({ commit }: StartState): ChangedFile[] {
    const diff = (format: string) => this.#git('--no-optional-locks', 'diff', format, '--no-renames', commit, ...WORK).split('\n').filter(Boolean).map((line) => line.split('\t'))
    const statuses = new Map(diff('--name-status').map(([status = '', path = '']) => [path, status]))
    const tracked = diff('--numstat').map(([added, deleted, path = '']) => ({ path, status: statuses.get(path) ?? 'M', added: Number(added) || 0, deleted: Number(deleted) || 0 }))
    const root = this.#git('rev-parse', '--show-toplevel')
    const untracked = this.#git('ls-files', '--others', '--exclude-standard', '--full-name', ...WORK).split('\n').filter((path) => path !== '' && existsSync(join(root, path)))
    return [...tracked, ...untracked.map((path) => ({ path, status: 'A', added: readFileSync(join(root, path), 'utf8').split('\n').length - 1, deleted: 0 }))]
  }

  /** Removes the lock of a git command that was killed. Call it only when no other program uses this checkout. */
  unlock(): void {
    rmSync(this.#git('rev-parse', '--path-format=absolute', '--git-path', 'index.lock'), { force: true })
  }

  /** True if a commit of a branch, or the index, has or had this file. */
  everTracked(path: string): boolean {
    return this.#git('ls-files', '--', path) !== '' || this.#git('log', '--all', '--max-count=1', '--format=%h', '--', path) !== ''
  }

  /** Lets git ignore this path on this computer, in all worktrees. It changes nothing when git ignores the path already. */
  hide(path: string): void {
    if (this.#try('check-ignore', '--quiet', path).status === 0) return
    const file = this.#excludeFile()
    const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}${this.#hiddenLines(path)}`)
  }

  /** Removes the lines of hide(). A line of the person stays. */
  show(path: string): void {
    const file = this.#excludeFile()
    if (existsSync(file)) writeFileSync(file, readFileSync(file, 'utf8').replace(this.#hiddenLines(path), ''))
  }

  /** Without the last "/", the pattern also hides a link to a folder. */
  #hiddenLines(path: string): string {
    return `${HIDDEN}\n/${this.#git('rev-parse', '--show-prefix')}${path.replace(/\/+$/, '')}\n`
  }

  #excludeFile(): string {
    return this.#git('rev-parse', '--path-format=absolute', '--git-path', 'info/exclude')
  }

  #select({ name, base }: TicketBranch) {
    const isNew = this.#try('rev-parse', '--verify', '--quiet', `refs/heads/${name}`).status !== 0
    return this.#try('switch', '--quiet', ...(isNew ? ['--create', name, base] : [name]))
  }

  #commitWork(message: string, ...options: string[]): string | undefined {
    this.#git('add', '--all', ...WORK)
    const isMerging = this.#isMerging()
    if (!isMerging && this.#try('diff', '--cached', '--quiet', ...WORK).status === 0) return undefined
    // Git does not permit a list of paths in a merge.
    this.#git('commit', '--quiet', '--message', message, ...options, ...(isMerging ? [] : WORK))
    return this.#git('rev-parse', 'HEAD')
  }

  #isMerging(): boolean {
    return this.#try('rev-parse', '--verify', '--quiet', 'MERGE_HEAD').status === 0
  }

  /** The files that still have conflict markers. An agent can correct a file and forget "git add". */
  #conflicts(): string[] {
    const root = this.#git('rev-parse', '--show-toplevel')
    const unmerged = this.#git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean)
    return unmerged.filter((file) => existsSync(join(root, file)) && /^<<<<<<< /m.test(readFileSync(join(root, file), 'utf8')))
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
