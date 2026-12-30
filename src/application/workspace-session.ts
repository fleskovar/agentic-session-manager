import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { SessionControl } from '../domain/session-control.ts'
import type { SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import type { JsonEdit, WorkspaceRecord } from '../domain/workspace.ts'
import { ClaudeCode } from '../infrastructure/claude/claude-code.ts'
import { ClaudeConfiguration, ENVIRONMENT, MCP_SERVERS, type ClaudeInstallation } from '../infrastructure/claude/claude-configuration.ts'
import { Repository } from '../infrastructure/repository.ts'
import { findProject } from '../infrastructure/settings.ts'
import { folderId } from '../infrastructure/state.ts'
import { BoardLocation } from '../infrastructure/tickets/board-location.ts'
import { AgentPackage } from './agent-package.ts'
import { runSetupCommands } from './session.ts'
import { mainProjectFolder, workspaceFolder } from './worktree.ts'

const SETTINGS = '.claude/settings.local.json'
/** Claude Code reads the rules in each folder of ".claude/rules". */
const RULES = '.claude/rules/asm-session'
/** The packages have their own files in the same folder. */
const OWN_RULE = 'asm-session-type.md'
const HARNESS = 'claude'
const RECORD = 'record.json'
/** The copies of the files that a person changed. */
const KEPT = 'kept'
const SQLITE_BUSY = 5
/** Longer than each installation of packages. */
const MAX_WAIT_MS = 24 * 60 * 60 * 1000

/** The session type that is active in one checkout for Claude Code: its start, its change and its end. */
export class WorkspaceSession {
  readonly #checkout: string
  readonly #claude: ClaudeCode
  readonly #repository: Repository
  /** The data of this checkout. It is outside the project, so git and the other tools of the project do not see it. */
  readonly #folder: string

  constructor(checkout: string, claude: ClaudeCode) {
    this.#checkout = checkout
    this.#claude = claude
    this.#repository = new Repository(checkout)
    this.#folder = join(homedir(), '.asm/claude', folderId(checkout))
  }

  active(): WorkspaceRecord | undefined {
    return existsSync(this.#recordFile) ? this.#readRecord(this.#recordFile) : undefined
  }

  /** The variables that the active session sets for a conversation. */
  variables(): Record<string, unknown> {
    const edits = this.active()?.edits.filter(({ path }) => path[0] === ENVIRONMENT) ?? []
    return Object.fromEntries(edits.map(({ path, value }) => [path.at(-1), value]))
  }

  /** The names of the MCP servers that the active session added. */
  servers(): string[] {
    return this.active()?.edits.filter(({ path }) => path.at(-2) === MCP_SERVERS).map(({ path }) => path.at(-1) ?? '') ?? []
  }

  /** What prevents that Claude Code uses all of the active session type. */
  problems(): string[] {
    const { edits = [], isComplete = true } = this.active() ?? {}
    const missing = edits.filter(({ file, path, value, isListEntry }) => {
      const present = this.#claude.file(file).valueAt(path)
      return isListEntry ? !(Array.isArray(present) && present.includes(value)) : !isDeepStrictEqual(present, value)
    })
    return [
      ...(isComplete ? [] : ['The last change did not finish. Run "asm claude session new" or "asm claude session end".']),
      ...missing.map(({ file, path }) => path.at(-1) === 'hasTrustDialogAccepted'
        ? `${file} has no trust for the folder with the skills, so Claude Code ignores them. Run "asm claude session new" again.`
        : `${file} does not have the value of the session in ${path.join('.')}. Run "asm claude session new" again.`),
    ]
  }

  /** Stops with all missing requirements in one message. It changes nothing. */
  requireSupport(sessionType: SessionType): void {
    const version = this.#claude.version()
    const missing = [
      ...(version && !this.#claude.isSupported(version) ? [`Claude Code ${ClaudeCode.minimumVersion} or later. The present version is ${version}. Run "claude update".`] : []),
      ...(new AgentPackage(this.#checkout, sessionType, HARNESS).canInstall() ? [] : ['The program apm in the PATH. Install it from https://github.com/microsoft/apm.']),
      ...this.#repositoryProblems(),
      ...(existsSync(join(this.#checkout, RULES)) && !this.active() ? [`No folder ${RULES} in the project, because asm uses this name. Move the folder.`] : []),
      ...this.#fileProblems(sessionType),
    ]
    if (missing.length > 0) throw new UserError(`A session in Claude Code needs:\n${missing.map((line) => `- ${line}`).join('\n')}`)
  }

  /** Prepares the new session, removes the earlier one, then changes the files of Claude Code. Returns messages for the person. */
  async start(sessionType: SessionType): Promise<string[]> {
    return this.#alone(async () => {
      const installation = this.#prepare(sessionType)
      const removed = await this.#remove()
      const takenServers = await this.#activate(sessionType, installation)
      return [
        ...removed,
        ...takenServers.map((name) => `asm did not add the MCP server "${name}", because Claude Code already has a server with this name. That server stays.`),
        ...(this.#claude.version() ? [] : ['The command "claude" is not in the PATH, so asm cannot check the version of Claude Code. '
          + `The session needs ${ClaudeCode.minimumVersion} or later.`]),
        ...new ClaudeConfiguration(sessionType, installation).ignoredKeys().map((key) => `"${key}" of the session type has no effect in Claude Code.`),
      ]
    })
  }

  /** Removes the active session. Returns messages for the person, or nothing without an active session. */
  async end(): Promise<string[]> {
    return existsSync(this.#folder) ? this.#alone(() => this.#remove()) : []
  }

  /** Does one action at a time on this computer, because the worktrees of a repository share files. */
  async #alone(action: () => Promise<string[]>): Promise<string[]> {
    mkdirSync(dirname(this.#folder), { recursive: true })
    const lock = new DatabaseSync(join(dirname(this.#folder), 'commands.lock'), { timeout: 0 })
    try {
      this.#take(lock)
      try {
        return await action()
      } finally {
        // An action that failed, or a command that stopped earlier, can leave the folder of a session that is not active.
        this.#removeUnusedFolders()
      }
    } finally {
      lock.close()
    }
  }

  /**
   * Waits for a different command. SQLite releases its lock also when a process stops, and the lock has no time limit.
   * The empty file stays, because a different process can wait for it. Without data, it needs no journal file.
   */
  #take(lock: DatabaseSync): void {
    const statements = 'PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE'
    try {
      lock.exec(statements)
    } catch (error) {
      if (!(error instanceof Error && 'errcode' in error && error.errcode === SQLITE_BUSY)) throw error
      console.error('This command waits until a different "asm claude session" command ends.')
      lock.exec(`PRAGMA busy_timeout = ${MAX_WAIT_MS}; ${statements}`)
    }
  }

  /** Each step can run again, because a stop at any step leaves the record. The record goes away last. */
  async #remove(): Promise<string[]> {
    const record = this.active()
    if (!record) return []
    const others = this.#otherSessions(record.repository).filter(({ checkout }) => existsSync(checkout))
    const isShared = (edit: JsonEdit) => others.some(({ edits }) => edits.some((other) => isDeepStrictEqual(other, edit)))
    const edits = record.edits.filter((edit) => !isShared(edit))
    const changedValues: string[] = []
    for (const [file, fileEdits] of [...Map.groupBy(edits, (edit) => edit.file)].reverse()) {
      const changed = await this.#claude.file(file).undo(fileEdits)
      changedValues.push(...changed.map(({ path }) => `${file} has a different value in ${path.join('.')} now. asm does not change it.`))
    }
    const copies = this.#keepChangedFiles(record)
    const rules = join(this.#checkout, RULES)
    rmSync(rules, { recursive: true, force: true })
    if (others.length === 0) {
      this.#repository.show(RULES)
      // The file can have private settings that the person added during the session.
      if (!existsSync(join(this.#checkout, SETTINGS))) this.#repository.show(SETTINGS)
    }
    for (const folder of [dirname(rules), join(this.#checkout, '.claude')]) this.#removeEmptyFolder(folder)
    rmSync(this.#recordFile)
    return [`Removed the session type "${record.sessionType}" from Claude Code.`, ...changedValues, ...(copies.length > 0 ? [`You changed these files of the session. asm kept a copy of each one:\n${copies.map((path) => `  ${path}`).join('\n')}`] : [])]
  }

  get #recordFile(): string {
    return join(this.#folder, RECORD)
  }

  #repositoryProblems(): string[] {
    if (this.#repository.root() === undefined) return [`A git repository. ${this.#checkout} is not in one. Run "git init".`]
    if (this.#repository.everTracked(SETTINGS)) return [`A file ${SETTINGS} that git never tracked. It is private to one person, but a commit of this repository has it.`]
    return []
  }

  /** Makes the edits and does not write them. An edit of a file that is not valid is an error. */
  #fileProblems(sessionType: SessionType): string[] {
    const configuration = new ClaudeConfiguration(sessionType, { folder: this.#folder, packageFolder: this.#folder, board: this.#folder, project: this.#checkout, otherEdits: [] })
    const attempts = [() => configuration.settings(this.#claude.settings(this.#checkout)), () => configuration.state(this.#claude.state())]
    return attempts.flatMap((attempt) => {
      try {
        attempt()
        return []
      } catch (error) {
        if (error instanceof UserError) return [error.message]
        throw error
      }
    })
  }

  /** Installs the packages in a new folder and runs the setup commands. It changes nothing that Claude Code reads. */
  #prepare(sessionType: SessionType): ClaudeInstallation {
    const project = findProject(sessionType.folder)
    // The packages and the setup commands get the board too.
    new BoardLocation(mainProjectFolder(project), sessionType.board).share()
    mkdirSync(this.#folder, { recursive: true })
    // Claude Code compares the full path of a folder with the trusted folders.
    const folder = realpathSync(mkdtempSync(join(this.#folder, 'session-')))
    const packageFolder = join(folder, sessionType.reference.workerName())
    mkdirSync(packageFolder)
    new AgentPackage(packageFolder, sessionType, HARNESS).install()
    runSetupCommands(sessionType.setup, workspaceFolder(project, this.#checkout))
    const repository = mainProjectFolder(this.#checkout)
    return {
      folder,
      packageFolder,
      board: process.env.LPM_BOARD_PATH,
      project: this.#repository.isLinkedWorktree() ? repository : this.#checkout,
      otherEdits: this.#otherSessions(repository).flatMap(({ edits }) => edits),
    }
  }

  /** The record comes first, so that a later command can remove a session that is not complete. Returns the MCP servers that it could not add. */
  async #activate(sessionType: SessionType, installation: ClaudeInstallation): Promise<string[]> {
    const configuration = new ClaudeConfiguration(sessionType, installation)
    const rules = this.#rules(sessionType, installation.packageFolder)
    const takenServers = configuration.takenServers(this.#claude.state())
    const record: WorkspaceRecord = {
      sessionType: `${sessionType.reference}`,
      checkout: this.#checkout,
      repository: mainProjectFolder(this.#checkout),
      folder: installation.folder,
      edits: [...configuration.state(this.#claude.state()), ...configuration.settings(this.#claude.settings(this.#checkout))],
      files: {
        ...Object.fromEntries(this.#filesIn(join(installation.packageFolder, '.claude')).map((path) => [path, this.#hash(readFileSync(path))])),
        ...Object.fromEntries(Object.entries(rules).map(([path, text]) => [path, this.#hash(text)])),
      },
      isComplete: false,
    }
    this.#writeRecord(record)
    this.#repository.hide(RULES)
    // The person decided if git ignores a file that exists.
    if (!existsSync(join(this.#checkout, SETTINGS))) this.#repository.hide(SETTINGS)
    for (const [path, text] of Object.entries(rules)) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    }
    for (const [file, edits] of Map.groupBy(record.edits, (edit) => edit.file)) await this.#claude.file(file).apply(edits)
    this.#writeRecord({ ...record, isComplete: true })
    return takenServers
  }

  /** The path and the text of each file with instructions. A rule of a package keeps its condition for some files. */
  #rules(sessionType: SessionType, packageFolder: string): Record<string, string> {
    const target = join(this.#checkout, RULES)
    const source = join(packageFolder, '.claude/rules')
    // The person selects the permission mode in Claude Code.
    const control = new SessionControl({ ...sessionType, permission_mode: 'allow_all' }, 'person', 'AskUserQuestion')
    return {
      ...Object.fromEntries(this.#filesIn(source).map((path) => [join(target, relative(source, path)), this.#withFullLinks(path)])),
      [join(target, OWN_RULE)]: [sessionType.instructions, control.instructions()].filter(Boolean).join('\n\n'),
    }
  }

  /** Copies each new and each changed file of the session, because it can contain work of the person. */
  #keepChangedFiles({ folder, files }: WorkspaceRecord): string[] {
    const packages = existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name)) : []
    const places = [{ root: this.#checkout, path: RULES }, ...packages.map((root) => ({ root, path: '.claude' }))]
    const changed = places.flatMap(({ root, path }) => this.#filesIn(join(root, path))
      .filter((file) => files[file] !== this.#hash(readFileSync(file)))
      .map((file) => ({ file, copy: join(this.#folder, KEPT, basename(folder), relative(root, file)) })))
    for (const { file, copy } of changed) cpSync(file, copy)
    return changed.map(({ copy }) => copy)
  }

  /** All worktrees of a repository share the MCP servers and the list of the files that git ignores. A person can delete a worktree without "end". */
  #otherSessions(repository: string): WorkspaceRecord[] {
    const all = dirname(this.#folder)
    const records = readdirSync(all).map((name) => join(all, name, RECORD)).filter(existsSync).map((file) => this.#readRecord(file))
    return records.filter((other) => other.repository === repository && other.checkout !== this.#checkout)
  }

  #removeUnusedFolders(): void {
    if (!existsSync(this.#folder)) return
    const active = this.active()
    const used = [KEPT, ...(active ? [RECORD, basename(active.folder)] : [])]
    for (const name of readdirSync(this.#folder).filter((entry) => !used.includes(entry))) rmSync(join(this.#folder, name), { recursive: true, force: true })
    this.#removeEmptyFolder(this.#folder)
  }

  #writeRecord(record: WorkspaceRecord): void {
    // In one step, because no command can read a part of a record.
    const next = `${this.#recordFile}.next`
    writeFileSync(next, JSON.stringify(record, null, 2))
    renameSync(next, this.#recordFile)
  }

  #readRecord(file: string): WorkspaceRecord {
    return JSON.parse(readFileSync(file, 'utf8')) as WorkspaceRecord
  }

  #filesIn(folder: string): string[] {
    if (!existsSync(folder)) return []
    return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map(({ parentPath, name }) => join(parentPath, name))
  }

  /** The text of a rule. Its relative links start from the package, so they have no meaning in the folder of the project. */
  #withFullLinks(file: string): string {
    return readFileSync(file, 'utf8').replace(/(?<=\]\()\.\.?\/[^)\s]+/g, (link) => {
      const target = resolve(dirname(file), link)
      return existsSync(target.replace(/#.*/, '')) ? target : link
    })
  }

  #hash(content: string | Buffer): string {
    return createHash('sha256').update(content).digest('hex')
  }

  #removeEmptyFolder(folder: string): void {
    if (existsSync(folder) && readdirSync(folder).length === 0) rmdirSync(folder)
  }
}
