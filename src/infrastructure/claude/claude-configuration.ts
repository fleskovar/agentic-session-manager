import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Hook } from '../../domain/guardrail.ts'
import type { PermissionRule, SessionType } from '../../domain/session.ts'
import type { JsonEdit, WorkspaceEngine } from '../../domain/workspace.ts'
import { JsonFile } from '../json-file.ts'

/** The key of the settings file with the variables of a conversation. */
export const ENVIRONMENT = 'env'
/** The key with the MCP servers, in the state file and in ".mcp.json". */
export const MCP_SERVERS = 'mcpServers'

const HOOK_FILE = join(import.meta.dirname, '../../entry/claude-hook.ts')
/** In seconds, for the work of the tool itself and for the hooks that wait for a different hook of the conversation. */
const HOOK_RESERVE = 600
/** The forms of the command "asm" in a shell. */
const ASM = ['asm', '*/asm', 'npx asm', '*/cli.ts']

/** An entry of a hook event in the settings of Claude Code. */
interface HookEntry {
  hooks: object[]
}

/** The folders of one workspace session, its board, and the other sessions of the repository. */
export interface ClaudeInstallation {
  /** Only the tool uses this folder. */
  folder: string
  /** The skills and the sub-agents. Claude Code reads this folder. Its name is the prefix of a skill that the project also has. */
  packageFolder: string
  checkout: string
  engine: WorkspaceEngine
  /** The folders of the active guardrails in the project. */
  guardrailFolders: string[]
  /** The light-plan board of the project, if it has one. */
  board?: string
  /** Claude Code stores the private MCP servers for this folder. All worktrees of a repository have the same one. */
  project: string
  /** The changes of the sessions in the other worktrees. */
  otherEdits: readonly JsonEdit[]
}

/** What a session type means for Claude Code, as edits of its files. */
export class ClaudeConfiguration {
  readonly #sessionType: SessionType
  readonly #installation: ClaudeInstallation

  constructor(sessionType: SessionType, installation: ClaudeInstallation) {
    this.#sessionType = sessionType
    this.#installation = installation
  }

  /** The folder with the skills and the sub-agents, the hooks and the variables. With `autonomy: auto`, the agent has no tool for questions. */
  settings(file: JsonFile): JsonEdit[] {
    return [
      file.edit(['permissions', 'additionalDirectories'], this.#installation.packageFolder, true),
      ...(this.#sessionType.autonomy === 'auto' ? [file.edit(['permissions', 'deny'], 'AskUserQuestion', true)] : []),
      ...this.#hookEvents().map((event) => file.edit(['hooks', event], this.#hookEntry(), true)),
      ...Object.entries(this.#variables()).map(([name, value]) => file.edit([ENVIRONMENT, name], value, false)),
    ]
  }

  /** The trust for the folder with the skills, and the MCP servers. Without the trust, Claude Code ignores the skills and prints no warning. */
  state(file: JsonFile): JsonEdit[] {
    return [
      file.edit(['projects', this.#installation.packageFolder, 'hasTrustDialogAccepted'], true, false),
      ...Object.keys(this.#servers()).flatMap((name) => this.#serverEdit(file, name) ?? []),
    ]
  }

  /** The names of the MCP servers that the session cannot add, because a different server has the name. */
  takenServers(file: JsonFile): string[] {
    return Object.keys(this.#servers()).filter((name) => !this.#serverEdit(file, name))
  }

  /** The agent must not change or end its own session. A new guardrail is permitted, because it is not active. */
  protection(): PermissionRule[] {
    const { folder, engine, guardrailFolders } = this.#installation
    const { folder: types, name } = this.#sessionType
    const files = [
      '*/.claude/settings.local.json',
      '*/.claude/rules/asm-session/*',
      // The folder of all workspace sessions.
      join(dirname(dirname(folder)), '*'),
      join(types, `${name}.session.yml`),
      join(types, name, '*'),
      ...guardrailFolders.map((path) => join(path, '*')),
      // The file of a guardrail can be outside its folder. A built-in check has only a name.
      ...engine.guardrails.map(({ use }) => use).filter(isAbsolute),
    ]
    return [
      ...files.map((resource): PermissionRule => ({ action: 'edit', resource, effect: 'deny' })),
      ...ASM.flatMap((program) => ['new', 'end'].map((command): PermissionRule => ({ action: 'shell', resource: `${program} claude session ${command} *`, effect: 'deny' }))),
    ]
  }

  /** The keys of the session type that have no effect in Claude Code. */
  ignoredKeys(): string[] {
    const { effort, opencode, folder, name } = this.#sessionType
    const plugins = existsSync(join(folder, name, 'plugins')) || undefined
    const optional = { effort, opencode, plugins }
    const used = Object.entries(optional).filter(([, value]) => typeof value === 'object' ? Object.keys(value).length > 0 : value !== undefined)
    return ['model', 'project_assets', 'permission_mode', ...used.map(([key]) => key)]
  }

  /** The servers of the session type and of its packages, as apm writes them for Claude Code. */
  #servers(): Record<string, unknown> {
    return new JsonFile(join(this.#installation.packageFolder, '.mcp.json')).valueAt([MCP_SERVERS]) as Record<string, unknown> | undefined ?? {}
  }

  /** Nothing when a different server has the name. Two sessions with the same server have the same edit, so the last one removes the server. */
  #serverEdit(file: JsonFile, name: string): JsonEdit | undefined {
    const { project, otherEdits } = this.#installation
    const edit = file.edit(['projects', project, MCP_SERVERS, name], this.#servers()[name], false)
    const isAbsent = edit.earlier === undefined
    const shared = otherEdits.find((other) => other.file === edit.file && isDeepStrictEqual(other.path, edit.path) && isDeepStrictEqual(other.value, edit.value))
    if (shared && (isAbsent || isDeepStrictEqual(edit.earlier, edit.value))) return shared
    // The person can also have the server for all projects.
    return isAbsent && file.valueAt([MCP_SERVERS, name]) === undefined ? edit : undefined
  }

  /** The permission rules need the event before a tool call. Each other event is only for a guardrail, because each hook starts a process. */
  #hookEvents(): string[] {
    const has = (hook: Hook) => this.#installation.engine.guardrails.some(({ hooks }) => hooks.includes(hook))
    return [
      'PreToolUse',
      ...(has('start') ? ['UserPromptSubmit'] : []),
      ...(has('after-tool') ? ['PostToolUse', 'PostToolUseFailure'] : []),
      ...(has('stop') ? ['Stop'] : []),
    ]
  }

  /** The absolute paths are necessary, because VS Code does not have the PATH of the terminal. */
  #hookEntry(): HookEntry {
    const { checkout, engine: { guardrails, timeLimit = 0 } } = this.#installation
    const timeout = HOOK_RESERVE + guardrails.length * timeLimit / 1000
    return { hooks: [{ type: 'command', command: process.execPath, args: [HOOK_FILE, checkout], timeout, onFailure: 'block', statusMessage: 'Guardrails of asm' }] }
  }

  #variables(): Record<string, string> {
    const { subagent_model, background_model } = this.#sessionType.claude
    const { board } = this.#installation
    const hasStop = this.#hookEvents().includes('Stop')
    return {
      ...(subagent_model && { CLAUDE_CODE_SUBAGENT_MODEL: subagent_model }),
      ...(background_model && { ANTHROPIC_DEFAULT_HAIKU_MODEL: background_model }),
      ...(board && { LPM_BOARD_PATH: board }),
      // Claude Code ends the answer after 8 blocks in sequence. "max_blocks" decides this for a session type.
      ...(hasStop && { CLAUDE_CODE_STOP_HOOK_BLOCK_CAP: '0' }),
    }
  }
}
