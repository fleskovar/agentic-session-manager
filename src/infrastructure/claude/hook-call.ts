import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { StopEvent, ToolEvent, type GuardrailEvent } from '../../domain/guardrail.ts'
import type { PermissionEffect } from '../../domain/session.ts'
import { toAction, toOpenCodeTool } from '../opencode/tool-names.ts'
import { ShellCommand } from './shell-command.ts'

/** The text that Claude Code gives to a hook, as JSON. */
interface HookInput {
  hook_event_name: string
  /** The conversation. It stays the same when the conversation continues later. */
  session_id: string
  cwd: string
  tool_name?: string
  tool_input?: Record<string, unknown>
  /** True when the agent continues because of an earlier stop hook. */
  stop_hook_active?: boolean
}

/** What a permission rule checks, in the form of OpenCode. */
export interface PermissionTarget {
  /** For example "edit", "shell" or "<server>_<tool>". */
  action: string
  /** For example a path or one command. */
  resource: string
}

/** These tools do the same as a tool of OpenCode with a different name. */
const SIMILAR_TOOLS: Record<string, string> = { Monitor: 'shell', PowerShell: 'shell', NotebookEdit: 'edit', AskUserQuestion: 'question' }

const INPUT_NAMES: Record<string, string> = {
  file_path: 'path',
  notebook_path: 'path',
  old_string: 'oldString',
  new_string: 'newString',
  replace_all: 'replaceAll',
  glob: 'include',
  subagent_type: 'agent',
  skill: 'id',
  run_in_background: 'background',
}

/** The input that OpenCode compares with a rule. A different tool has the resource "*". */
const RESOURCE_INPUTS: Record<string, string> = { webfetch: 'url', websearch: 'query', skill: 'id', subagent: 'agent', grep: 'pattern', glob: 'pattern' }

/** One call of a hook. It translates between Claude Code and the guardrails. */
export class HookCall {
  readonly #input: HookInput

  static read(text: string): HookCall {
    return new HookCall(JSON.parse(text) as HookInput)
  }

  constructor(input: HookInput) {
    this.#input = input
  }

  conversation(): string {
    return this.#input.session_id
  }

  /** The folder where the agent works now. It can be in a worktree. */
  folder(): string {
    return this.#input.cwd
  }

  /** With the tool names and the input names of OpenCode, so that one guardrail works in the two harnesses. */
  event(): GuardrailEvent | undefined {
    switch (this.#input.hook_event_name) {
      case 'PreToolUse': return this.#toolEvent('before-tool')
      case 'PostToolUse':
      case 'PostToolUseFailure': return this.#toolEvent('after-tool')
      case 'Stop': return new StopEvent()
      default: return undefined
    }
  }

  /** What the permission rules check before a tool call. A path in the project is relative, as in OpenCode. Without a project, it is absolute. */
  resources(project = ''): PermissionTarget[] {
    const event = this.event()
    if (!(event instanceof ToolEvent) || event.hook !== 'before-tool') return []
    const action = toAction(event.tool)
    const input = event.input as Record<string, unknown>
    if (typeof input.path === 'string' && (action === 'edit' || action === 'read')) return this.#fileTargets(action, this.#realPath(input.path), project)
    const commands = action === 'shell' ? new ShellCommand(String(input.command ?? '')).parts() : []
    if (commands.length > 0) return commands.map((resource) => ({ action, resource }))
    return [{ action, resource: String(input[RESOURCE_INPUTS[action] ?? ''] ?? '*') }]
  }

  /** True when the agent ends its answer. */
  isEnd(): boolean {
    return this.#input.hook_event_name === 'Stop'
  }

  /** True when the agent ends its answer for the first time after a message of the person. */
  isNewAnswer(): boolean {
    return this.isEnd() && !this.#input.stop_hook_active
  }

  /** The JSON answer in the form that the event needs. The person reads the message of an allowed call. */
  output(effect: PermissionEffect, message = ''): string {
    const { hook_event_name } = this.#input
    if (effect === 'allow') return message && JSON.stringify({ systemMessage: message })
    if (hook_event_name !== 'PreToolUse') return JSON.stringify({ decision: 'block', reason: message })
    return JSON.stringify({ hookSpecificOutput: { hookEventName: hook_event_name, permissionDecision: effect, permissionDecisionReason: message } })
  }

  #fileTargets(action: string, path: string, project: string): PermissionTarget[] {
    if (!project) return [{ action, resource: path }]
    if (path.startsWith(join(project, '/'))) return [{ action, resource: relative(project, path) }]
    return [{ action, resource: path }, { action: 'external_directory', resource: join(dirname(path), '*') }]
  }

  /** The path without links. The last parts of the path of a new file do not exist. */
  #realPath(path: string): string {
    if (existsSync(path)) return realpathSync(path)
    return dirname(path) === path ? path : join(this.#realPath(dirname(path)), basename(path))
  }

  #toolEvent(hook: ToolEvent['hook']): ToolEvent {
    const { tool_name = '', tool_input = {} } = this.#input
    const tool = SIMILAR_TOOLS[tool_name] ?? toOpenCodeTool(tool_name) ?? tool_name
    if (tool_name.startsWith('mcp__')) return new ToolEvent(hook, tool, tool_input)
    return new ToolEvent(hook, tool, Object.fromEntries(Object.entries(tool_input).map(([name, value]) => [INPUT_NAMES[name] ?? name, value])))
  }
}
