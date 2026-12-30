import { StopEvent, ToolEvent, type GuardrailEvent } from '../../domain/guardrail.ts'
import type { PermissionEffect } from '../../domain/session.ts'
import { toOpenCodeTool } from '../opencode/tool-names.ts'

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

/** These tools have no equivalent in OpenCode, but they do the same as one of its tools. */
const SIMILAR_TOOLS: Record<string, string> = { Monitor: 'shell', PowerShell: 'shell', NotebookEdit: 'edit' }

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

  #toolEvent(hook: ToolEvent['hook']): ToolEvent {
    const { tool_name = '', tool_input = {} } = this.#input
    const tool = SIMILAR_TOOLS[tool_name] ?? toOpenCodeTool(tool_name) ?? tool_name
    if (tool_name.startsWith('mcp__')) return new ToolEvent(hook, tool, tool_input)
    return new ToolEvent(hook, tool, Object.fromEntries(Object.entries(tool_input).map(([name, value]) => [INPUT_NAMES[name] ?? name, value])))
  }
}
