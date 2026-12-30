import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionType } from '../../domain/session.ts'
import type { JsonEdit } from '../../domain/workspace.ts'
import type { JsonFile } from '../json-file.ts'

/** The key of the settings file with the variables of a conversation. */
export const ENVIRONMENT = 'env'

/** The folders of one workspace session, and its board. */
export interface ClaudeInstallation {
  /** Only the tool uses this folder. */
  folder: string
  /** The skills and the sub-agents. Claude Code reads this folder. Its name is the prefix of a skill that the project also has. */
  packageFolder: string
  /** The light-plan board of the project, if it has one. */
  board?: string
}

/** What a session type means for Claude Code, as edits of its files. */
export class ClaudeConfiguration {
  readonly #sessionType: SessionType
  readonly #installation: ClaudeInstallation

  constructor(sessionType: SessionType, installation: ClaudeInstallation) {
    this.#sessionType = sessionType
    this.#installation = installation
  }

  /** The folder with the skills and the sub-agents, and the variables. */
  settings(file: JsonFile): JsonEdit[] {
    return [
      file.edit(['permissions', 'additionalDirectories'], this.#installation.packageFolder, true),
      ...Object.entries(this.#variables()).map(([name, value]) => file.edit([ENVIRONMENT, name], value, false)),
    ]
  }

  /** The trust for the folder with the skills. Without it, Claude Code ignores them and prints no warning. */
  state(file: JsonFile): JsonEdit[] {
    return [file.edit(['projects', this.#installation.packageFolder, 'hasTrustDialogAccepted'], true, false)]
  }

  /** The keys of the session type that have no effect in Claude Code. */
  ignoredKeys(): string[] {
    const { effort, opencode, mcp, permissions, guardrails, folder, name } = this.#sessionType
    const plugins = existsSync(join(folder, name, 'plugins')) || undefined
    const optional = { effort, opencode, mcp, permissions, guardrails, plugins }
    const used = Object.entries(optional).filter(([, value]) => typeof value === 'object' ? Object.keys(value).length > 0 : value !== undefined)
    return ['model', 'project_assets', 'permission_mode', ...used.map(([key]) => key)]
  }

  #variables(): Record<string, string> {
    const { subagent_model, background_model } = this.#sessionType.claude
    const { board } = this.#installation
    return {
      ...(subagent_model && { CLAUDE_CODE_SUBAGENT_MODEL: subagent_model }),
      ...(background_model && { ANTHROPIC_DEFAULT_HAIKU_MODEL: background_model }),
      ...(board && { LPM_BOARD_PATH: board }),
    }
  }
}
