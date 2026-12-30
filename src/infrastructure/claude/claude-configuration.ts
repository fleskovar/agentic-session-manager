import type { SessionType } from '../../domain/session.ts'
import type { JsonEdit } from '../../domain/workspace.ts'
import type { JsonFile } from '../json-file.ts'

/** The folders of one workspace session. */
export interface ClaudeInstallation {
  /** Only the tool uses this folder. */
  folder: string
  /** The skills and the sub-agents. Claude Code reads this folder. Its name is the prefix of a skill that the project also has. */
  packageFolder: string
}

/** What a session type means for Claude Code, as edits of its files. */
export class ClaudeConfiguration {
  readonly #sessionType: SessionType
  readonly #installation: ClaudeInstallation

  constructor(sessionType: SessionType, installation: ClaudeInstallation) {
    this.#sessionType = sessionType
    this.#installation = installation
  }

  /** The folder with the skills and the sub-agents. */
  settings(file: JsonFile): JsonEdit[] {
    return [file.edit(['permissions', 'additionalDirectories'], this.#installation.packageFolder, true)]
  }

  /** The trust for the folder with the skills. Without it, Claude Code ignores them and prints no warning. */
  state(file: JsonFile): JsonEdit[] {
    return [file.edit(['projects', this.#installation.packageFolder, 'hasTrustDialogAccepted'], true, false)]
  }

  /** The keys of the session type that have no effect in Claude Code. */
  ignoredKeys(): string[] {
    const { effort, opencode, mcp, permissions, guardrails, board } = this.#sessionType
    const optional = { effort, opencode, mcp, permissions, guardrails, board }
    const used = Object.entries(optional).filter(([, value]) => typeof value === 'object' ? Object.keys(value).length > 0 : value !== undefined)
    return ['model', 'project_assets', 'permission_mode', ...used.map(([key]) => key)]
  }
}
