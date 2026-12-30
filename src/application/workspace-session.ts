import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { SessionControl } from '../domain/session-control.ts'
import type { SessionType } from '../domain/session.ts'
import { UserError } from '../domain/user-error.ts'
import type { WorkspaceRecord } from '../domain/workspace.ts'
import { ClaudeCode } from '../infrastructure/claude/claude-code.ts'
import { ClaudeConfiguration, type ClaudeInstallation } from '../infrastructure/claude/claude-configuration.ts'
import { Repository } from '../infrastructure/repository.ts'
import { findProject } from '../infrastructure/settings.ts'
import { folderId } from '../infrastructure/state.ts'
import { AgentPackage } from './agent-package.ts'
import { runSetupCommands } from './session.ts'
import { mainProjectFolder, workspaceFolder } from './worktree.ts'

const SETTINGS = '.claude/settings.local.json'
/** Claude Code reads the rules in each folder of ".claude/rules". */
const RULES = '.claude/rules/asm-session'
/** The packages have their own files in the same folder. */
const OWN_RULE = 'asm-session-type.md'
const HARNESS = 'claude'

/** The session type that is active in one checkout for Claude Code: its start and its end. */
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

  /** What prevents that Claude Code uses all of the active session type. */
  problems(): string[] {
    const { edits = [], isComplete = true } = this.active() ?? {}
    const missing = edits.filter(({ file, path, value, isListEntry }) => {
      const present = this.#claude.file(file).valueAt(path)
      return isListEntry ? !(Array.isArray(present) && present.includes(value)) : present !== value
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
    const installation = this.#prepare(sessionType)
    try {
      const kept = await this.end()
      await this.#activate(sessionType, installation)
      return [
        ...kept,
        ...(this.#claude.version() ? [] : ['The command "claude" is not in the PATH, so asm cannot check the version of Claude Code. '
          + `The session needs ${ClaudeCode.minimumVersion} or later.`]),
        ...new ClaudeConfiguration(sessionType, installation).ignoredKeys().map((key) => `The key "${key}" has no effect in Claude Code.`),
      ]
    } catch (error) {
      // An active session needs this folder, also when it is not complete.
      if (this.active()?.folder !== installation.folder) rmSync(installation.folder, { recursive: true, force: true })
      throw error
    }
  }

  /** Removes the active session. Returns a message for each value and each file that a person changed. */
  async end(): Promise<string[]> {
    const record = this.active()
    if (!record) return []
    const changedValues: string[] = []
    for (const [file, edits] of [...Map.groupBy(record.edits, (edit) => edit.file)].reverse()) {
      const changed = await this.#claude.file(file).undo(edits)
      changedValues.push(...changed.map(({ path }) => `${file} has a different value in ${path.join('.')} now. asm does not change it.`))
    }
    const copies = this.#keepChangedFiles(record)
    const rules = join(this.#checkout, RULES)
    rmSync(rules, { recursive: true, force: true })
    if (!this.#hasSessionInOtherWorktree(record)) {
      this.#repository.show(RULES)
      // The file can have private settings that the person added during the session.
      if (!existsSync(join(this.#checkout, SETTINGS))) this.#repository.show(SETTINGS)
    }
    for (const folder of [dirname(rules), join(this.#checkout, '.claude')]) this.#removeEmptyFolder(folder)
    rmSync(record.folder, { recursive: true, force: true })
    rmSync(this.#recordFile)
    this.#removeEmptyFolder(this.#folder)
    return [...changedValues, ...(copies.length > 0 ? [`You changed these files of the session. asm kept a copy of each one:\n${copies.map((path) => `  ${path}`).join('\n')}`] : [])]
  }

  get #recordFile(): string {
    return join(this.#folder, 'record.json')
  }

  #repositoryProblems(): string[] {
    if (this.#repository.root() === undefined) return [`A git repository. ${this.#checkout} is not in one. Run "git init".`]
    if (this.#repository.everTracked(SETTINGS)) return [`A file ${SETTINGS} that git never tracked. It is private to one person, but a commit of this repository has it.`]
    return []
  }

  /** Makes the edits and does not write them. An edit of a file that is not valid is an error. */
  #fileProblems(sessionType: SessionType): string[] {
    const configuration = new ClaudeConfiguration(sessionType, { folder: this.#folder, packageFolder: this.#folder })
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
    mkdirSync(this.#folder, { recursive: true })
    // Claude Code compares the full path of a folder with the trusted folders.
    const folder = realpathSync(mkdtempSync(join(this.#folder, 'session-')))
    try {
      const packageFolder = join(folder, sessionType.reference.workerName())
      mkdirSync(packageFolder)
      new AgentPackage(packageFolder, sessionType, HARNESS).install()
      runSetupCommands(sessionType.setup, workspaceFolder(findProject(sessionType.folder), this.#checkout))
      return { folder, packageFolder }
    } catch (error) {
      rmSync(folder, { recursive: true, force: true })
      this.#removeEmptyFolder(this.#folder)
      throw error
    }
  }

  /** The record comes first, so that a later command can remove a session that is not complete. */
  async #activate(sessionType: SessionType, installation: ClaudeInstallation): Promise<void> {
    const configuration = new ClaudeConfiguration(sessionType, installation)
    const rules = this.#rules(sessionType, installation.packageFolder)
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
      .map((file) => ({ file, copy: join(this.#folder, 'kept', basename(folder), relative(root, file)) })))
    for (const { file, copy } of changed) cpSync(file, copy)
    return changed.map(({ copy }) => copy)
  }

  /** All worktrees of a repository share the list of the files that git ignores. */
  #hasSessionInOtherWorktree({ repository, checkout }: WorkspaceRecord): boolean {
    const all = dirname(this.#folder)
    const records = readdirSync(all).map((name) => join(all, name, 'record.json')).filter(existsSync).map((file) => this.#readRecord(file))
    return records.some((other) => other.repository === repository && other.checkout !== checkout && existsSync(other.checkout))
  }

  #writeRecord(record: WorkspaceRecord): void {
    writeFileSync(this.#recordFile, JSON.stringify(record, null, 2))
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
