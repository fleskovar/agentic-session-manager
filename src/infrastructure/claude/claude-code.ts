import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { FileLock } from '../file-lock.ts'
import { JsonFile } from '../json-file.ts'

const STATE_FILE = '.claude.json'

/** The program Claude Code and its files. */
export class ClaudeCode {
  /** Earlier versions load no skills from the folders in "permissions.additionalDirectories". */
  static readonly minimumVersion = '2.1.349'
  readonly #environment: NodeJS.ProcessEnv

  constructor(environment: NodeJS.ProcessEnv) {
    this.#environment = environment
  }

  /** Nothing when the command "claude" is not in the PATH. The extension for VS Code has its own program. */
  version(): string | undefined {
    const { stdout } = spawnSync('claude', ['--version'], { env: this.#environment, encoding: 'utf8' })
    return /\d+\.\d+\.\d+/.exec(stdout ?? '')?.[0]
  }

  isSupported(version: string): boolean {
    return version.localeCompare(ClaudeCode.minimumVersion, 'en', { numeric: true }) >= 0
  }

  /** The private settings of a checkout. */
  settings(checkout: string): JsonFile {
    return this.file(join(checkout, '.claude/settings.local.json'))
  }

  /** The trusted folders and the MCP servers of the person. */
  state(): JsonFile {
    return this.file(join(this.#environment.CLAUDE_CONFIG_DIR || homedir(), STATE_FILE))
  }

  /** True when a settings file turns off all hooks. The first file with the key decides. */
  hasDisabledHooks(checkout: string): boolean {
    const project = this.file(join(checkout, '.claude/settings.json'))
    const person = this.file(join(this.#environment.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'))
    return [this.settings(checkout), project, person].map((file) => file.valueAt(['disableAllHooks'])).find((value) => value !== undefined) === true
  }

  /** Claude Code writes its state file often, and only while it holds this lock. */
  file(path: string): JsonFile {
    return new JsonFile(path, basename(path) === STATE_FILE ? new FileLock(`${path}.lock`) : undefined)
  }
}
